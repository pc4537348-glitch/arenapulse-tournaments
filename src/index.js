import { TournamentLobby } from "./lobby_do.js";

export { TournamentLobby };

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
};

function getIstDateStr(offsetDays = 0) {
  const ms = Date.now() + (5.5 * 3600 * 1000) + (offsetDays * 86400 * 1000);
  return new Date(ms).toISOString().slice(0, 10);
}

const DEFAULT_ADS_CONFIG = {
  enabled: false,
  sponsor_title: "",
  sponsor_link: "",
  sponsor_img: "",
  ad_html: "",
  reward_url: "",
  reward_coins: 2,
  daily_ad_limit: 5
};

async function getAdsConfig(env) {
  const row = await env.DB.prepare(
    "SELECT meta FROM wallet_transactions WHERE user_id = 0 AND tx_type = 'ads_config' ORDER BY id DESC LIMIT 1"
  ).first();
  if (row && row.meta) {
    try {
      const p = JSON.parse(row.meta);
      if (p && typeof p === "object") return { ...DEFAULT_ADS_CONFIG, ...p };
    } catch {}
  }
  return DEFAULT_ADS_CONFIG;
}

const DEFAULT_PRIZE_RULES = {
  per_kill: 1,
  top_label: "Top 5",
  top_coins: 10,
  first_coins: 30,
  daily_checkin: 5,
  referral_coins: 10
};

async function getPrizeRules(env) {
  const row = await env.DB.prepare(
    "SELECT meta FROM wallet_transactions WHERE user_id = 0 AND tx_type = 'prize_config' ORDER BY id DESC LIMIT 1"
  ).first();
  if (row && row.meta) {
    try {
      const p = JSON.parse(row.meta);
      if (p && typeof p === "object") return { ...DEFAULT_PRIZE_RULES, ...p };
    } catch {}
  }
  return DEFAULT_PRIZE_RULES;
}

const DEFAULT_SHOP_ITEMS = [
  { id: "play_10", name: "₹10 Google Play Code", cost: 100, icon: "/icons/reward-play.png" },
  { id: "uc_60", name: "60 BGMI UC / 80 FF Diamonds", cost: 500, icon: "/icons/reward-uc.png" },
  { id: "play_50", name: "₹50 Google Play Code", cost: 500, icon: "/icons/reward-play.png" },
  { id: "vip_1500", name: "FF Weekly / 300 BGMI UC", cost: 1500, icon: "/icons/reward-vip.png" }
];

async function getShopItems(env) {
  const row = await env.DB.prepare(
    "SELECT meta FROM wallet_transactions WHERE user_id = 0 AND tx_type = 'shop_config' ORDER BY id DESC LIMIT 1"
  ).first();
  if (row && row.meta) {
    try {
      const parsed = JSON.parse(row.meta);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {}
  }
  return DEFAULT_SHOP_ITEMS;
}

function ok(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function err(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), { status, headers: JSON_HEADERS });
}

function isAdmin(request, env) {
  const key = request.headers.get("X-Admin-Key") || "";
  return Boolean(env.ADMIN_SECRET) && key === env.ADMIN_SECRET;
}

function b64UrlToUint8Array(str) {
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

async function verifyFirebaseIdToken(idToken, projectId) {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Invalid Firebase token format");

  const header = JSON.parse(new TextDecoder().decode(b64UrlToUint8Array(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64UrlToUint8Array(parts[1])));

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) throw new Error("Token projectId mismatch");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Token issuer mismatch");
  if (payload.exp <= now) throw new Error("Session expired, please sign in again");

  const jwksRes = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  const { keys } = await jwksRes.json();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Signing key not found");

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = b64UrlToUint8Array(parts[2]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signedData);
  if (!valid) throw new Error("Invalid Firebase token signature");

  return {
    identifier: payload.email || payload.phone_number || payload.sub,
    name: payload.name || ""
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        if (url.pathname === "/api/health") {
          return ok({ ok: true, service: "ArenaPulse Free Tournaments & Coins" });
        }

        if (url.pathname === "/api/tournaments" && request.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT id, title, game, mode, 0 AS entry_fee, prize_pool, 0 AS commission_pct, max_slots, filled_slots, starts_at, status, CASE WHEN room_id IS NOT NULL AND room_id != '' THEN 1 ELSE 0 END AS room_ready FROM tournaments ORDER BY id DESC"
          ).all();
          return ok({ ok: true, tournaments: results });
        }

        if (url.pathname === "/api/tournaments/room" && request.method === "GET") {
          const tid = Number(url.searchParams.get("tournament_id"));
          const uid = Number(url.searchParams.get("user_id"));
          if (!tid || !uid) return err("tournament_id and user_id required");

          const reg = await env.DB.prepare(
            "SELECT id FROM registrations WHERE tournament_id = ? AND user_id = ?"
          ).bind(tid, uid).first();
          if (!reg) return err("Join this tournament first to view Room ID & Password", 403);

          const tourney = await env.DB.prepare(
            "SELECT room_id, room_password FROM tournaments WHERE id = ?"
          ).bind(tid).first();
          if (!tourney || !tourney.room_id) {
            return err("Room ID & Password will drop 10 minutes before match start", 404);
          }
          return ok({ ok: true, room_id: tourney.room_id, room_password: tourney.room_password || "" });
        }

        if (url.pathname === "/api/auth/login" && request.method === "POST") {
          const { email, phone, username, device_fp, firebase_id_token, ref_code } = await request.json();
          let accountKey = (email || phone || "").trim().toLowerCase();
          let displayName = (username || "").trim();

          if (env.FIREBASE_PROJECT_ID) {
            if (!firebase_id_token) return err("Google Sign-In required", 401);
            const verified = await verifyFirebaseIdToken(firebase_id_token, env.FIREBASE_PROJECT_ID);
            accountKey = verified.identifier.toLowerCase();
            if (!displayName && verified.name) displayName = verified.name;
          } else if (!accountKey) {
            return err("Email required");
          }

          let user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(accountKey).first();
          let referral_bonus = 0;
          if (!user) {
            const fallbackName = displayName || accountKey.split("@")[0] || "Player";
            await env.DB.prepare(
              "INSERT INTO users (phone, username, device_fp, free_match_used, deposit_balance, winning_balance) VALUES (?, ?, ?, 0, 0, 0)"
            ).bind(accountKey, fallbackName, device_fp || "").run();

            user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(accountKey).first();

            const cleanRef = String(ref_code || "").trim().toUpperCase();
            const match = cleanRef.match(/^AP(\d+)$/);
            if (match && user) {
              const referrerId = Number(match[1]);
              if (referrerId && referrerId !== user.id) {
                const referrer = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(referrerId).first();
                const fpDup = device_fp
                  ? await env.DB.prepare("SELECT id FROM users WHERE device_fp = ? AND id != ?").bind(device_fp, user.id).first()
                  : null;
                if (referrer && !fpDup) {
                  const rules = await getPrizeRules(env);
                  const bonus = Math.max(1, Number(rules.referral_coins || 10));
                  await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
                    .bind(bonus, user.id).run();
                  await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
                    .bind(bonus, referrer.id).run();
                  await env.DB.prepare(
                    "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'referral_bonus', ?, ?)"
                  ).bind(user.id, bonus, `Joined via AP${referrer.id}`).run();
                  await env.DB.prepare(
                    "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'referral_bonus', ?, ?)"
                  ).bind(referrer.id, bonus, `Referred user #${user.id}`).run();
                  referral_bonus = bonus;
                  user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
                }
              }
            }
          }
          return ok({ ok: true, user, referral_bonus });
        }

        if (url.pathname === "/api/ads" && request.method === "GET") {
          const ads = await getAdsConfig(env);
          return ok({ ok: true, ads });
        }

        if (url.pathname === "/api/ads/reward" && request.method === "POST") {
          const { user_id } = await request.json();
          const uid = Number(user_id);
          if (!uid) return err("user_id required");

          const ads = await getAdsConfig(env);
          if (!ads.enabled || !ads.reward_url) return err("Rewarded ads not active");

          const today = getIstDateStr(0);
          const { results: todayRows } = await env.DB.prepare(
            "SELECT meta FROM wallet_transactions WHERE user_id = ? AND tx_type = 'ad_reward'"
          ).bind(uid).all();
          const todayCount = (todayRows || []).filter((r) => {
            try { return JSON.parse(r.meta || "{}").date === today; } catch { return false; }
          }).length;

          const limit = Math.max(1, Number(ads.daily_ad_limit || 5));
          if (todayCount >= limit) {
            return err(`Daily ad limit (${limit}/day) reached. Try tomorrow!`);
          }

          const coins = Math.max(1, Number(ads.reward_coins || 2));
          await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
            .bind(coins, uid).run();
          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'ad_reward', ?, ?)"
          ).bind(uid, coins, JSON.stringify({ date: today, coins })).run();

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first();
          return ok({ ok: true, user, coins_earned: coins, remaining: limit - todayCount - 1 });
        }

        if (url.pathname === "/api/prize-rules" && request.method === "GET") {
          const rules = await getPrizeRules(env);
          return ok({ ok: true, rules });
        }

        if (url.pathname === "/api/shop" && request.method === "GET") {
          const items = await getShopItems(env);
          return ok({ ok: true, items });
        }

        if (url.pathname === "/api/leaderboard" && request.method === "GET") {
          const { results: rewardRows } = await env.DB.prepare(
            "SELECT w.user_id, w.meta, u.username, u.free_match_used AS wins FROM wallet_transactions w JOIN users u ON w.user_id = u.id WHERE w.tx_type = 'coin_reward'"
          ).all();

          const killMap = {};
          for (const row of rewardRows || []) {
            let kills = 0;
            try {
              const parsed = JSON.parse(row.meta || "{}");
              kills = Number(parsed.kills || 0);
            } catch {
              const m = String(row.meta || "").match(/(\d+)\s+Kills/i);
              if (m) kills = Number(m[1]);
            }
            if (!killMap[row.user_id]) {
              killMap[row.user_id] = { username: row.username, total_kills: 0, wins: row.wins || 0 };
            }
            killMap[row.user_id].total_kills += kills;
          }
          const top_kills = Object.values(killMap)
            .filter((x) => x.total_kills > 0)
            .sort((a, b) => b.total_kills - a.total_kills)
            .slice(0, 20);

          const { results: top_exchange } = await env.DB.prepare(
            "SELECT u.username, SUM(ABS(w.amount)) AS total_exchanged FROM wallet_transactions w JOIN users u ON w.user_id = u.id WHERE w.tx_type IN ('redeem_pending', 'redeem_delivered') GROUP BY u.id ORDER BY total_exchanged DESC LIMIT 20"
          ).all();

          return ok({ ok: true, top_kills, top_exchange: top_exchange || [] });
        }

        if (url.pathname === "/api/user/profile" && request.method === "GET") {
          const uid = Number(url.searchParams.get("user_id"));
          if (!uid) return err("user_id required");
          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first();
          if (!user) return err("User not found", 404);
          const { results: redeems } = await env.DB.prepare(
            "SELECT id, tx_type, amount, meta, created_at FROM wallet_transactions WHERE user_id = ? AND tx_type IN ('redeem_pending', 'redeem_delivered', 'redeem_rejected') ORDER BY id DESC LIMIT 20"
          ).bind(uid).all();

          const rules = await getPrizeRules(env);
          const today = getIstDateStr(0);
          const yesterday = getIstDateStr(-1);
          const lastCheckin = await env.DB.prepare(
            "SELECT meta FROM wallet_transactions WHERE user_id = ? AND tx_type = 'daily_checkin' ORDER BY id DESC LIMIT 1"
          ).bind(uid).first();

          let checked_in_today = false;
          let checkin_streak = 0;
          if (lastCheckin && lastCheckin.meta) {
            try {
              const cm = JSON.parse(lastCheckin.meta);
              if (cm.date === today) {
                checked_in_today = true;
                checkin_streak = Number(cm.streak || 1);
              } else if (cm.date === yesterday) {
                checkin_streak = Number(cm.streak || 1);
              }
            } catch {}
          }

          return ok({ ok: true, user, redeems, checked_in_today, checkin_streak, daily_checkin_coins: rules.daily_checkin });
        }

        if (url.pathname === "/api/checkin" && request.method === "POST") {
          const { user_id } = await request.json();
          const uid = Number(user_id);
          if (!uid) return err("user_id required");
          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first();
          if (!user) return err("User not found", 404);

          const today = getIstDateStr(0);
          const yesterday = getIstDateStr(-1);
          const lastCheckin = await env.DB.prepare(
            "SELECT meta FROM wallet_transactions WHERE user_id = ? AND tx_type = 'daily_checkin' ORDER BY id DESC LIMIT 1"
          ).bind(uid).first();

          let streak = 1;
          if (lastCheckin && lastCheckin.meta) {
            try {
              const cm = JSON.parse(lastCheckin.meta);
              if (cm.date === today) {
                return err("Already checked in today! Come back tomorrow.", 409);
              }
              if (cm.date === yesterday) {
                streak = Number(cm.streak || 1) + 1;
              }
            } catch {}
          }

          const rules = await getPrizeRules(env);
          const coins = Math.max(1, Number(rules.daily_checkin || 5));

          await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
            .bind(coins, uid).run();
          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'daily_checkin', ?, ?)"
          ).bind(uid, coins, JSON.stringify({ date: today, streak, coins })).run();

          const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first();
          return ok({ ok: true, user: updatedUser, checked_in_today: true, checkin_streak: streak, coins_earned: coins });
        }

        if (url.pathname === "/api/redeem" && request.method === "POST") {
          const { user_id, item_id, target } = await request.json();
          const shopItems = await getShopItems(env);
          const item = shopItems.find((x) => x.id === item_id);
          if (!item) return err("Invalid reward item");
          if (!user_id || !target || !target.trim()) return err("Game UID or Email required");

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(Number(user_id)).first();
          if (!user) return err("User not found", 404);
          if ((user.winning_balance || 0) < item.cost) {
            return err(`Need ${item.cost} Coins (You have ${user.winning_balance || 0})`);
          }

          await env.DB.prepare("UPDATE users SET winning_balance = winning_balance - ? WHERE id = ?")
            .bind(item.cost, user.id).run();

          const meta = JSON.stringify({ item_id, item_name: item.name, target: target.trim(), note: "" });
          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'redeem_pending', ?, ?)"
          ).bind(user.id, -item.cost, meta).run();

          const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
          const { results: redeems } = await env.DB.prepare(
            "SELECT id, tx_type, amount, meta, created_at FROM wallet_transactions WHERE user_id = ? AND tx_type IN ('redeem_pending', 'redeem_delivered', 'redeem_rejected') ORDER BY id DESC LIMIT 20"
          ).bind(user.id).all();

          return ok({ ok: true, user: updatedUser, redeems });
        }

        if (url.pathname === "/api/tournaments/join" && request.method === "POST") {
          const { user_id, tournament_id, game_uid } = await request.json();
          if (!user_id || !tournament_id || !game_uid) {
            return err("user_id, tournament_id, and game_uid are required");
          }
          const cleanUid = game_uid.trim();

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?").bind(tournament_id).first();
          if (!user || !tourney) return err("User or tournament not found", 404);

          const existing = await env.DB.prepare(
            "SELECT id FROM registrations WHERE tournament_id = ? AND (user_id = ? OR game_uid = ?)"
          ).bind(tourney.id, user.id, cleanUid).first();
          if (existing) {
            return err("You or this Game UID already joined this tournament", 409);
          }

          const doId = env.LOBBY_DO.idFromName(`tourney-${tourney.id}`);
          const stub = env.LOBBY_DO.get(doId);
          const reserveRes = await stub.fetch("https://lobby/reserve", {
            method: "POST",
            body: JSON.stringify({ maxSlots: tourney.max_slots, currentFilled: tourney.filled_slots })
          });
          const reserveData = await reserveRes.json();
          if (!reserveData.ok) return err(reserveData.error || "Lobby full", 409);

          await env.DB.prepare(
            "INSERT INTO registrations (tournament_id, user_id, game, game_uid, paid_amount) VALUES (?, ?, ?, ?, 0)"
          ).bind(tourney.id, user.id, tourney.game, cleanUid).run();

          await env.DB.prepare("UPDATE tournaments SET filled_slots = ? WHERE id = ?")
            .bind(reserveData.filled_slots, tourney.id).run();

          const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
          return ok({ ok: true, filled_slots: reserveData.filled_slots, user: updatedUser });
        }

        if (url.pathname === "/api/support/messages" && request.method === "GET") {
          const uid = Number(url.searchParams.get("user_id")); if (!uid) return err("user_id required");
          const { results } = await env.DB.prepare("SELECT id, meta, created_at FROM wallet_transactions WHERE user_id = ? AND tx_type = 'support_msg' ORDER BY id ASC LIMIT 100").bind(uid).all();
          const messages = results.map((r) => { let m = {}; try { m = JSON.parse(r.meta || "{}"); } catch {} return { id: r.id, sender: m.sender === "admin" ? "admin" : "user", text: String(m.text || ""), ts: m.ts || 0 }; });
          return ok({ ok: true, messages });
        }
        if (url.pathname === "/api/support/send" && request.method === "POST") {
          const { user_id, text } = await request.json(); const uid = Number(user_id), clean = String(text || "").trim().slice(0, 500);
          if (!uid || !clean) return err("user_id and text required");
          if (!(await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(uid).first())) return err("User not found", 404);
          const p = { sender: "user", text: clean, ts: Date.now() };
          await env.DB.prepare("INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'support_msg', 0, ?)").bind(uid, JSON.stringify(p)).run();
          return ok({ ok: true, message: p });
        }
        // ---------------- ADMIN ENDPOINTS ----------------
        if (url.pathname.startsWith("/api/admin/")) {
          if (!isAdmin(request, env)) {
            return err("Unauthorized: Invalid or missing Admin Secret Key", 401);
          }

          if (url.pathname === "/api/admin/ads" && request.method === "GET") {
            const ads = await getAdsConfig(env);
            return ok({ ok: true, ads });
          }

          if (url.pathname === "/api/admin/ads" && request.method === "POST") {
            const body = await request.json();
            const ads = {
              enabled: Boolean(body.enabled),
              sponsor_title: String(body.sponsor_title || "").trim(),
              sponsor_link: String(body.sponsor_link || "").trim(),
              sponsor_img: String(body.sponsor_img || "").trim(),
              ad_html: String(body.ad_html || "").trim(),
              reward_url: String(body.reward_url || "").trim(),
              reward_coins: Math.max(1, Math.floor(Number(body.reward_coins || 2))),
              daily_ad_limit: Math.max(1, Math.floor(Number(body.daily_ad_limit || 5)))
            };
            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (0, 'ads_config', 0, ?)"
            ).bind(JSON.stringify(ads)).run();
            return ok({ ok: true, ads, message: "Ads & Sponsor settings saved!" });
          }

          if (url.pathname === "/api/admin/prize-rules" && request.method === "GET") {
            const rules = await getPrizeRules(env);
            return ok({ ok: true, rules });
          }

          if (url.pathname === "/api/admin/prize-rules" && request.method === "POST") {
            const { per_kill, top_label, top_coins, first_coins, daily_checkin, referral_coins } = await request.json();
            const rules = {
              per_kill: Math.max(0, Math.floor(Number(per_kill ?? 1))),
              top_label: String(top_label || "Top 5").trim() || "Top 5",
              top_coins: Math.max(0, Math.floor(Number(top_coins ?? 10))),
              first_coins: Math.max(0, Math.floor(Number(first_coins ?? 30))),
              daily_checkin: Math.max(1, Math.floor(Number(daily_checkin ?? 5))),
              referral_coins: Math.max(1, Math.floor(Number(referral_coins ?? 10)))
            };
            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (0, 'prize_config', 0, ?)"
            ).bind(JSON.stringify(rules)).run();
            return ok({ ok: true, rules, message: "Prize rules updated!" });
          }

          if (url.pathname === "/api/admin/shop" && request.method === "GET") {
            const items = await getShopItems(env);
            return ok({ ok: true, items });
          }

          if (url.pathname === "/api/admin/shop" && request.method === "POST") {
            const { items } = await request.json();
            if (!Array.isArray(items) || !items.length) return err("At least 1 shop item required");
            const cleaned = items
              .map((x, idx) => ({
                id: String(x.id || `item_${Date.now()}_${idx}`).trim(),
                name: String(x.name || "").trim(),
                cost: Math.max(1, Math.floor(Number(x.cost || 0))),
                icon: String(x.icon || "/icons/reward-play.png").trim()
              }))
              .filter((x) => x.name && x.cost > 0);
            if (!cleaned.length) return err("Valid item name and coin price required");
            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (0, 'shop_config', 0, ?)"
            ).bind(JSON.stringify(cleaned)).run();
            return ok({ ok: true, items: cleaned, message: "Redeem Shop updated!" });
          }

          if (url.pathname === "/api/admin/verify" && request.method === "GET") {
            const { results } = await env.DB.prepare(
              "SELECT id, title, game, mode, 0 AS entry_fee, prize_pool, 0 AS commission_pct, max_slots, filled_slots, starts_at, room_id, room_password, status FROM tournaments ORDER BY id DESC"
            ).all();
            return ok({ ok: true, tournaments: results });
          }

          if (url.pathname === "/api/admin/players" && request.method === "GET") {
            const tid = Number(url.searchParams.get("tournament_id"));
            if (!tid) return err("tournament_id required");
            const { results } = await env.DB.prepare(
              "SELECT r.id, r.user_id, r.game, r.game_uid, r.created_at, u.username, u.phone AS email, u.free_match_used AS wins FROM registrations r JOIN users u ON r.user_id = u.id WHERE r.tournament_id = ? ORDER BY r.id DESC"
            ).bind(tid).all();
            return ok({ ok: true, players: results });
          }

          if (url.pathname === "/api/admin/users" && request.method === "GET") {
            const { results } = await env.DB.prepare(
              "SELECT id, username, phone AS email, free_match_used AS wins, winning_balance AS coins, created_at FROM users ORDER BY id DESC LIMIT 200"
            ).all();
            return ok({ ok: true, users: results });
          }

          if (url.pathname === "/api/admin/award-coins" && request.method === "POST") {
            const { tournament_id, user_id, kills, coins, is_winner } = await request.json();
            const killCount = Math.max(0, Math.floor(Number(kills || 0)));
            const totalCoins = Math.max(0, Math.floor(Number(coins || 0)));
            if (totalCoins <= 0 && killCount <= 0 && !is_winner) return err("Enter kills or coins to award");

            const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(Number(user_id)).first();
            if (!user) return err("User not found", 404);

            const winInc = is_winner ? 1 : 0;
            await env.DB.prepare(
              "UPDATE users SET winning_balance = winning_balance + ?, free_match_used = free_match_used + ? WHERE id = ?"
            ).bind(totalCoins, winInc, user.id).run();

            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'coin_reward', ?, ?)"
            ).bind(user.id, totalCoins, JSON.stringify({ tournament_id, kills: killCount, is_winner: Boolean(is_winner), totalCoins })).run();

            if (is_winner && tournament_id) {
              await env.DB.prepare("UPDATE tournaments SET status = 'completed' WHERE id = ?").bind(Number(tournament_id)).run();
            }

            return ok({ ok: true, coins_awarded: totalCoins, username: user.username });
          }

          if (url.pathname === "/api/admin/support" && request.method === "GET") {
            const { results } = await env.DB.prepare("SELECT w.id, w.user_id, w.meta, u.username, u.phone AS email FROM wallet_transactions w JOIN users u ON w.user_id = u.id WHERE w.tx_type = 'support_msg' ORDER BY w.id ASC LIMIT 500").all();
            const map = new Map();
            for (const r of results) {
              let m = {}; try { m = JSON.parse(r.meta || "{}"); } catch {}
              if (!map.has(r.user_id)) map.set(r.user_id, { user_id: r.user_id, username: r.username, email: r.email, messages: [] });
              map.get(r.user_id).messages.push({ id: r.id, sender: m.sender === "admin" ? "admin" : "user", text: String(m.text || ""), ts: m.ts || 0 });
            }
            const threads = Array.from(map.values()).map((x) => { const last = x.messages[x.messages.length - 1] || {}; return { ...x, messages: x.messages.slice(-20), last_id: last.id || 0, needs_reply: last.sender === "user" }; });
            threads.sort((a, b) => (a.needs_reply !== b.needs_reply ? (a.needs_reply ? -1 : 1) : b.last_id - a.last_id));
            return ok({ ok: true, threads });
          }
          if (url.pathname === "/api/admin/support/reply" && request.method === "POST") {
            const { user_id, text } = await request.json(); const uid = Number(user_id), clean = String(text || "").trim().slice(0, 500);
            if (!uid || !clean) return err("user_id and text required");
            const p = { sender: "admin", text: clean, ts: Date.now() };
            await env.DB.prepare("INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'support_msg', 0, ?)").bind(uid, JSON.stringify(p)).run();
            return ok({ ok: true });
          }
          if (url.pathname === "/api/admin/redeems" && request.method === "GET") {
            const { results } = await env.DB.prepare(
              "SELECT w.id, w.user_id, w.tx_type, w.amount, w.meta, w.created_at, u.username, u.phone AS email FROM wallet_transactions w JOIN users u ON w.user_id = u.id WHERE w.tx_type IN ('redeem_pending', 'redeem_delivered', 'redeem_rejected') ORDER BY CASE WHEN w.tx_type = 'redeem_pending' THEN 0 ELSE 1 END, w.id DESC LIMIT 100"
            ).all();
            return ok({ ok: true, redeems: results });
          }

          if (url.pathname === "/api/admin/redeems/action" && request.method === "POST") {
            const { tx_id, action, note } = await request.json();
            const tx = await env.DB.prepare("SELECT * FROM wallet_transactions WHERE id = ?").bind(Number(tx_id)).first();
            if (!tx || tx.tx_type !== "redeem_pending") return err("Pending redeem request not found");

            let info = {};
            try { info = JSON.parse(tx.meta || "{}"); } catch {}
            info.note = (note || "").trim();

            if (action === "deliver") {
              await env.DB.prepare("UPDATE wallet_transactions SET tx_type = 'redeem_delivered', meta = ? WHERE id = ?")
                .bind(JSON.stringify(info), tx.id).run();
              return ok({ ok: true, message: "Marked as Delivered!" });
            } else if (action === "reject") {
              const refund = Math.abs(tx.amount);
              await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
                .bind(refund, tx.user_id).run();
              await env.DB.prepare("UPDATE wallet_transactions SET tx_type = 'redeem_rejected', meta = ? WHERE id = ?")
                .bind(JSON.stringify(info), tx.id).run();
              return ok({ ok: true, message: `Rejected & refunded ${refund} Coins` });
            }
            return err("Invalid action");
          }

          if (url.pathname === "/api/admin/tournaments" && request.method === "POST") {
            const { title, game, mode, prize_pool, max_slots, starts_at } = await request.json();
            if (!title || !game || !mode || !starts_at) {
              return err("title, game, mode, and starts_at are required");
            }
            const pool = Number(prize_pool || 0);
            const slots = Number(max_slots || 48);

            await env.DB.prepare(
              "INSERT INTO tournaments (title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, filled_slots, starts_at, status) VALUES (?, ?, ?, 0, 1, ?, 0, ?, 0, ?, 'upcoming')"
            ).bind(title.trim(), game, mode, pool, slots, starts_at.trim()).run();

            return ok({ ok: true, message: "Free tournament created!" });
          }

          if (url.pathname === "/api/admin/room" && request.method === "POST") {
            const { tournament_id, room_id, room_password, status } = await request.json();
            if (!tournament_id || !room_id) return err("tournament_id and room_id required");

            await env.DB.prepare(
              "UPDATE tournaments SET room_id = ?, room_password = ?, status = ? WHERE id = ?"
            ).bind(room_id.trim(), (room_password || "").trim(), status || "live", Number(tournament_id)).run();

            const doId = env.LOBBY_DO.idFromName(`tourney-${tournament_id}`);
            const stub = env.LOBBY_DO.get(doId);
            await stub.fetch("https://lobby/room", {
              method: "POST",
              body: JSON.stringify({ room_id: room_id.trim(), room_password: (room_password || "").trim() })
            });

            return ok({ ok: true, message: "Room ID & Password updated!" });
          }

          if (url.pathname === "/api/admin/delete" && request.method === "POST") {
            const { tournament_id } = await request.json();
            const tid = Number(tournament_id);
            if (!tid) return err("tournament_id required");

            await env.DB.prepare("DELETE FROM registrations WHERE tournament_id = ?").bind(tid).run();
            await env.DB.prepare("DELETE FROM tournaments WHERE id = ?").bind(tid).run();
            return ok({ ok: true, message: "Tournament deleted!" });
          }
        }

        return err("Unknown API endpoint", 404);
      } catch (e) {
        return err(e.message || "Server error", 500);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
