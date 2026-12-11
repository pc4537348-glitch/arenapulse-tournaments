import { TournamentLobby } from "./lobby_do.js";

export { TournamentLobby };

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
};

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        if (url.pathname === "/api/health") {
          return ok({ ok: true, service: "ArenaPulse Cloudflare Worker" });
        }

        if (url.pathname === "/api/tournaments" && request.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT id, title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, filled_slots, starts_at, status, CASE WHEN room_id IS NOT NULL AND room_id != '' THEN 1 ELSE 0 END AS room_ready FROM tournaments ORDER BY id DESC"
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
          const { phone, username, device_fp } = await request.json();
          if (!phone || phone.length < 10) return err("Valid 10-digit phone number required");

          let user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(phone).first();
          if (!user) {
            const fpUser = device_fp
              ? await env.DB.prepare("SELECT id FROM users WHERE device_fp = ? AND free_match_used = 1").bind(device_fp).first()
              : null;
            const freeUsed = fpUser ? 1 : 0;

            await env.DB.prepare(
              "INSERT INTO users (phone, username, device_fp, free_match_used, deposit_balance, winning_balance) VALUES (?, ?, ?, ?, 100, 0)"
            ).bind(phone, username || `Player_${phone.slice(-4)}`, device_fp || "", freeUsed).run();

            user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(phone).first();
          }
          return ok({ ok: true, user });
        }

        if (url.pathname === "/api/tournaments/join" && request.method === "POST") {
          const { user_id, tournament_id, game_uid } = await request.json();
          if (!user_id || !tournament_id || !game_uid) {
            return err("user_id, tournament_id, and game_uid are required");
          }

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?").bind(tournament_id).first();
          if (!user || !tourney) return err("User or tournament not found", 404);

          if (tourney.is_welcome_free === 1 && user.free_match_used === 1) {
            return err("Free ₹0 welcome match already used! Please join paid rounds.", 403);
          }

          const payable = tourney.is_welcome_free === 1 ? 0 : tourney.entry_fee;
          if (user.deposit_balance < payable) {
            return err(`Insufficient deposit balance. Need ₹${payable}`, 402);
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
            "INSERT INTO registrations (tournament_id, user_id, game, game_uid, paid_amount) VALUES (?, ?, ?, ?, ?)"
          ).bind(tourney.id, user.id, tourney.game, game_uid.trim(), payable).run();

          if (payable > 0) {
            await env.DB.prepare("UPDATE users SET deposit_balance = deposit_balance - ? WHERE id = ?")
              .bind(payable, user.id).run();
            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'entry_fee', ?, ?)"
            ).bind(user.id, -payable, `Joined ${tourney.title}`).run();
          }

          if (tourney.is_welcome_free === 1) {
            await env.DB.prepare("UPDATE users SET free_match_used = 1 WHERE id = ?").bind(user.id).run();
          }

          await env.DB.prepare("UPDATE tournaments SET filled_slots = ? WHERE id = ?")
            .bind(reserveData.filled_slots, tourney.id).run();

          const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
          return ok({ ok: true, filled_slots: reserveData.filled_slots, user: updatedUser });
        }

        if (url.pathname === "/api/wallet/deposit" && request.method === "POST") {
          const { user_id, amount } = await request.json();
          const amt = Number(amount);
          if (!user_id || !amt || amt < 10) return err("Minimum deposit is ₹10");

          await env.DB.prepare("UPDATE users SET deposit_balance = deposit_balance + ? WHERE id = ?").bind(amt, user_id).run();
          await env.DB.prepare("INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'deposit', ?, 'UPI Deposit')")
            .bind(user_id, amt).run();
          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          return ok({ ok: true, user });
        }

        if (url.pathname === "/api/wallet/withdraw" && request.method === "POST") {
          const { user_id, amount, upi_id } = await request.json();
          const amt = Number(amount);
          const minWithdraw = Number(env.MIN_WITHDRAW_INR || 100);
          if (!upi_id || !upi_id.includes("@")) return err("Valid UPI ID required");
          if (!amt || amt < minWithdraw) return err(`Minimum withdrawal is ₹${minWithdraw}`);

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          if (!user || user.winning_balance < amt) return err("Insufficient winning balance");

          await env.DB.prepare("UPDATE users SET winning_balance = winning_balance - ? WHERE id = ?").bind(amt, user_id).run();
          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'withdraw', ?, ?)"
          ).bind(user_id, -amt, `UPI Payout to ${upi_id}`).run();

          const updated = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          return ok({ ok: true, user: updated });
        }

        // ---------------- ADMIN ENDPOINTS (Protected by X-Admin-Key) ----------------
        if (url.pathname.startsWith("/api/admin/")) {
          if (!isAdmin(request, env)) {
            return err("Unauthorized: Invalid or missing Admin Secret Key", 401);
          }

          if (url.pathname === "/api/admin/verify" && request.method === "GET") {
            const { results } = await env.DB.prepare(
              "SELECT id, title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, filled_slots, starts_at, room_id, room_password, status FROM tournaments ORDER BY id DESC"
            ).all();
            return ok({ ok: true, tournaments: results });
          }

          if (url.pathname === "/api/admin/tournaments" && request.method === "POST") {
            const { title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, starts_at } = await request.json();
            if (!title || !game || !mode || !starts_at) {
              return err("title, game, mode, and starts_at are required");
            }
            const fee = is_welcome_free ? 0 : Number(entry_fee || 0);
            const pool = Number(prize_pool || 0);
            const comm = Number(commission_pct ?? env.DEFAULT_COMMISSION_PCT ?? 15);
            const slots = Number(max_slots || 48);

            await env.DB.prepare(
              "INSERT INTO tournaments (title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, filled_slots, starts_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'upcoming')"
            ).bind(title.trim(), game, mode, fee, is_welcome_free ? 1 : 0, pool, comm, slots, starts_at.trim()).run();

            return ok({ ok: true, message: "Tournament created!" });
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

          if (url.pathname === "/api/admin/settle" && request.method === "POST") {
            const { tournament_id, winner_phone, winner_user_id } = await request.json();
            const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?").bind(tournament_id).first();
            if (!tourney) return err("Tournament not found", 404);

            let winner = null;
            if (winner_phone) {
              winner = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(winner_phone.trim()).first();
            } else if (winner_user_id) {
              winner = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(Number(winner_user_id)).first();
            }
            if (!winner) return err("Winner user not found", 404);

            const commission = Math.round((tourney.prize_pool * tourney.commission_pct) / 100);
            const netPrize = tourney.prize_pool - commission;

            await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
              .bind(netPrize, winner.id).run();
            await env.DB.prepare("UPDATE tournaments SET status = 'completed' WHERE id = ?")
              .bind(tournament_id).run();

            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'winning_credit', ?, ?)"
            ).bind(winner.id, netPrize, `Won ${tourney.title} (after ${tourney.commission_pct}% commission)`).run();

            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'platform_commission', ?, ?)"
            ).bind(0, commission, `Platform commission from ${tourney.title}`).run();

            return ok({
              ok: true,
              gross_prize: tourney.prize_pool,
              commission_taken: commission,
              winner_payout: netPrize,
              winner_username: winner.username
            });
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
