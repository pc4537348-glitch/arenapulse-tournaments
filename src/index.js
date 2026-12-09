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
          return ok({ ok: true, service: "ArenaPulse Cloudflare Worker" });
        }

        if (url.pathname === "/api/tournaments" && request.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT id, title, game, mode, entry_fee, is_welcome_free, prize_pool, commission_pct, max_slots, filled_slots, starts_at, status FROM tournaments ORDER BY id ASC"
          ).all();
          return ok({ ok: true, tournaments: results });
        }

        if (url.pathname === "/api/auth/login" && request.method === "POST") {
          const { phone, username, device_fp } = await request.json();
          if (!phone || phone.length < 10) return err("Valid 10-digit phone number required");

          let user = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(phone).first();
          if (!user) {
            // Check if this device fingerprint already claimed a free welcome match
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

          // Atomic slot lock via Durable Object
          const doId = env.LOBBY_DO.idFromName(`tourney-${tourney.id}`);
          const stub = env.LOBBY_DO.get(doId);
          const reserveRes = await stub.fetch("https://lobby/reserve", {
            method: "POST",
            body: JSON.stringify({ maxSlots: tourney.max_slots, currentFilled: tourney.filled_slots })
          });
          const reserveData = await reserveRes.json();
          if (!reserveData.ok) return err(reserveData.error || "Lobby full", 409);

          // Record registration & deduct entry fee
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

          // In production, verify Razorpay/Cashfree webhook signature here before crediting!
          await env.DB.prepare("UPDATE users SET deposit_balance = deposit_balance + ? WHERE id = ?").bind(amt, user_id).run();
          await env.DB.prepare("INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'deposit', ?, 'UPI Deposit')")
            .bind(user_id, amt).run();
          const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first();
          return ok({ ok: true, user });
        }

        if (url.pathname === "/api/admin/settle" && request.method === "POST") {
          const { tournament_id, winner_user_id } = await request.json();
          const tourney = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?").bind(tournament_id).first();
          if (!tourney) return err("Tournament not found", 404);

          const commission = Math.round((tourney.prize_pool * tourney.commission_pct) / 100);
          const netPrize = tourney.prize_pool - commission;

          await env.DB.prepare("UPDATE users SET winning_balance = winning_balance + ? WHERE id = ?")
            .bind(netPrize, winner_user_id).run();
          await env.DB.prepare("UPDATE tournaments SET status = 'completed' WHERE id = ?")
            .bind(tournament_id).run();

          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'winning_credit', ?, ?)"
          ).bind(winner_user_id, netPrize, `Won ${tourney.title} (after ${tourney.commission_pct}% commission)`).run();

          await env.DB.prepare(
            "INSERT INTO wallet_transactions (user_id, tx_type, amount, meta) VALUES (?, 'platform_commission', ?, ?)"
          ).bind(0, commission, `Platform commission from ${tourney.title}`).run();

          return ok({
            ok: true,
            gross_prize: tourney.prize_pool,
            commission_taken: commission,
            winner_payout: netPrize
          });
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

        return err("Unknown API endpoint", 404);
      } catch (e) {
        return err(e.message || "Server error", 500);
      }
    }

    // Serve static PWA files from ./public
    return env.ASSETS.fetch(request);
  }
};
