import { TournamentLobby } from "./lobby_do.js";

export { TournamentLobby };

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function ok(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function err(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), { status, headers: JSON_HEADERS });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    // API Routes
    if (url.pathname.startsWith("/api/")) {
      try {
        if (url.pathname === "/api/health") {
          return ok({ ok: true, service: "ArenaPulse" });
        }

        if (url.pathname === "/api/tournaments" && request.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT * FROM tournaments ORDER BY id ASC"
          ).all();
          return ok({ ok: true, tournaments: results });
        }

        if (url.pathname === "/api/auth/login" && request.method === "POST") {
          const { phone, username, device_fp } = await request.json();
          if (!phone || String(phone).trim().length < 10) {
            return err("Valid 10-digit phone is required");
          }

          const cleanPhone = String(phone).trim();
          let user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?")
            .bind(cleanPhone)
            .first();

          if (!user) {
            const fpUser = device_fp
              ? await env.DB.prepare("SELECT id FROM users WHERE device_fp = ?").bind(device_fp).first()
              : null;

            const freeUsed = fpUser ? 1 : 0;
            const safeName = (username && String(username).trim()) || `Player_${cleanPhone.slice(-4)}`;

            await env.DB.prepare(
              "INSERT INTO users (phone, username, device_fp, free_welcome_used) VALUES (?, ?, ?, ?)"
            ).bind(cleanPhone, safeName, device_fp || null, freeUsed).run();

            user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?")
              .bind(cleanPhone)
              .first();
          }

          return ok({ ok: true, user });
        }

        if (url.pathname === "/api/tournaments/join" && request.method === "POST") {
          const { user_id, tournament_id, game_uid } = await request.json();
          if (!user_id || !tournament_id || !game_uid) {
            return err("user_id, tournament_id and game_uid are required");
          }

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
            .bind(user_id)
            .first();
          const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?")
            .bind(tournament_id)
            .first();

          if (!user || !tourney) {
            return err("User or tournament not found", 404);
          }

          const isFreeWelcome = Number(tourney.is_welcome_free) === 1;

          if (isFreeWelcome && Number(user.free_welcome_used) === 1) {
            return err("Free welcome match already used on this account/device");
          }

          const payable = isFreeWelcome ? 0 : Number(tourney.entry_fee || 0);
          if (Number(user.deposit_balance || 0) < payable) {
            return err("Insufficient deposit balance");
          }

          // Atomic slot lock via Durable Object
          const doId = env.LOBBY_DO.idFromName(`tourney_${tourney.id}`);
          const stub = env.LOBBY_DO.get(doId);
          const reserveRes = await stub.fetch("https://lobby/reserve", {
            method: "POST",
            body: JSON.stringify({ maxSlots: Number(tourney.max_slots || 48) })
          });

          const reserveData = await reserveRes.json();
          if (!reserveData.ok) {
            return err(reserveData.error || "Slots full");
          }

          try {
            await env.DB.prepare(
              "INSERT INTO registrations (tournament_id, user_id, game_uid) VALUES (?, ?, ?)"
            ).bind(tourney.id, user.id, String(game_uid).trim()).run();
          } catch (regErr) {
            return err("Already joined with this account or Game UID");
          }

          if (payable > 0) {
            await env.DB.prepare(
              "UPDATE users SET deposit_balance = deposit_balance - ? WHERE id = ?"
            ).bind(payable, user.id).run();

            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, amount, tx_type, meta) VALUES (?, ?, 'entry_fee', ?)"
            ).bind(user.id, -payable, `Joined ${tourney.title}`).run();
          }

          if (isFreeWelcome) {
            await env.DB.prepare(
              "UPDATE users SET free_welcome_used = 1 WHERE id = ?"
            ).bind(user.id).run();
          }

          await env.DB.prepare(
            "UPDATE tournaments SET filled_slots = ? WHERE id = ?"
          ).bind(reserveData.filled_slots, tourney.id).run();

          const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
            .bind(user.id)
            .first();

          return ok({
            ok: true,
            filled_slots: reserveData.filled_slots,
            user: updatedUser
          });
        }

        if (url.pathname === "/api/wallet/deposit" && request.method === "POST") {
          const { user_id, amount } = await request.json();
          const amt = Number(amount);
          if (!user_id || !amt || amt < 10) {
            return err("Valid user_id and amount (>= 10) required");
          }

          await env.DB.prepare(
            "UPDATE users SET deposit_balance = deposit_balance + ? WHERE id = ?"
          ).bind(amt, user_id).run();

          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, amount, tx_type, meta) VALUES (?, ?, 'deposit', ?)"
          ).bind(user_id, amt, "Wallet deposit").run();

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
            .bind(user_id)
            .first();

          return ok({ ok: true, user });
        }

        if (url.pathname === "/api/admin/settle" && request.method === "POST") {
          const { tournament_id, winner_user_id, kills = 0, booyah = false } = await request.json();

          if (!tournament_id || !winner_user_id) {
            return err("tournament_id and winner_user_id are required");
          }

          const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?")
            .bind(tournament_id)
            .first();

          if (!tourney) {
            return err("Tournament not found", 404);
          }

          const numKills = Math.max(0, Number(kills) || 0);
          const hasBooyah = Boolean(booyah);

          // ₹5 per kill + ₹50 Booyah (agar kills/booyah diya gaya ho), warna prize_pool fallback
          const hasKillOrBooyahInput = numKills > 0 || hasBooyah;
          const grossPrize = hasKillOrBooyahInput
            ? (numKills * 5) + (hasBooyah ? 50 : 0)
            : Number(tourney.prize_pool || 0);

          // 10% platform commission
          const commissionRate = Number(env.PLATFORM_COMMISSION ?? 0.10);
          const commission = Math.round(grossPrize * commissionRate);
          const netPrize = Math.max(0, grossPrize - commission);

          await env.DB.prepare(
            "UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?"
          ).bind(netPrize, winner_user_id).run();

          await env.DB.prepare(
            "UPDATE tournaments SET status = 'completed' WHERE id = ?"
          ).bind(tournament_id).run();

          const summaryNote = hasKillOrBooyahInput
            ? `Won tournament #${tournament_id} (${numKills} kills${hasBooyah ? " + Booyah" : ""})`
            : `Won tournament #${tournament_id}`;

          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, amount, tx_type, meta) VALUES (?, ?, 'winning_credit', ?)"
          ).bind(winner_user_id, netPrize, summaryNote).run();

          if (commission > 0) {
            await env.DB.prepare(
              "INSERT INTO wallet_transactions (user_id, amount, tx_type, meta) VALUES (?, ?, 'platform_commission', ?)"
            ).bind(0, commission, `Platform commission (10%) for tournament #${tournament_id}`).run();
          }

          return ok({
            ok: true,
            kills: numKills,
            booyah: hasBooyah,
            gross_prize: grossPrize,
            commission_taken: commission,
            winner_payout: netPrize
          });
        }

        if (url.pathname === "/api/wallet/withdraw" && request.method === "POST") {
          const { user_id, amount, upi_id } = await request.json();
          const amt = Number(amount);
          const minWithdraw = Number(env.MIN_WITHDRAW || 50);

          if (!upi_id || !String(upi_id).includes("@")) {
            return err("Valid UPI ID is required");
          }
          if (!user_id || !amt || amt < minWithdraw) {
            return err(`Minimum withdrawal is ₹${minWithdraw}`);
          }

          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
            .bind(user_id)
            .first();

          if (!user || Number(user.winning_balance || 0) < amt) {
            return err("Insufficient winning balance");
          }

          await env.DB.prepare(
            "UPDATE users SET winning_balance = winning_balance - ? WHERE id = ?"
          ).bind(amt, user_id).run();

          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, amount, tx_type, meta) VALUES (?, ?, 'withdraw', ?)"
          ).bind(user_id, -amt, `UPI Payout to ${upi_id}`).run();

          const updated = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
            .bind(user_id)
            .first();

          return ok({ ok: true, user: updated });
        }

        return err("Unknown API endpoint", 404);
      } catch (e) {
        return err(e.message || "Server error", 500);
      }
    }

    // Serve static PWA files from ./public
    return env.ASSETS.fetch(request);
  }
};
