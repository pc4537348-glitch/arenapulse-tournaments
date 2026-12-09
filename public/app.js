// Register Service Worker for PWABuilder & Offline / Push support
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const state = {
  user: JSON.parse(localStorage.getItem("ap_user") || "null"),
  tournaments: [],
  filter: "ALL",
  selectedTournament: null
};

const FALLBACK_TOURNAMENTS = [
  { id: 1, title: "New Player Welcome Cup", game: "Free Fire", mode: "Solo", entry_fee: 0, is_welcome_free: 1, prize_pool: 500, commission_pct: 0, max_slots: 48, filled_slots: 19, starts_at: "Today, 8:00 PM IST", status: "upcoming" },
  { id: 2, title: "BGMI Erangel Squad Clash", game: "BGMI", mode: "Squad", entry_fee: 50, is_welcome_free: 0, prize_pool: 4000, commission_pct: 15, max_slots: 100, filled_slots: 64, starts_at: "Today, 9:00 PM IST", status: "upcoming" },
  { id: 3, title: "Free Fire Bermuda Rush", game: "Free Fire", mode: "Squad", entry_fee: 100, is_welcome_free: 0, prize_pool: 4800, commission_pct: 15, max_slots: 48, filled_slots: 31, starts_at: "Today, 10:00 PM IST", status: "upcoming" },
  { id: 4, title: "CODM Battle Royale Pro", game: "CODM", mode: "Solo", entry_fee: 30, is_welcome_free: 0, prize_pool: 1500, commission_pct: 15, max_slots: 50, filled_slots: 22, starts_at: "Tomorrow, 7:30 PM IST", status: "upcoming" }
];

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3000);
}

function syncUserUI() {
  const loginBtn = document.getElementById("loginBtn");
  const walletTotal = document.getElementById("walletTotal");
  const depBal = document.getElementById("depBal");
  const winBal = document.getElementById("winBal");

  if (state.user) {
    loginBtn.textContent = state.user.username;
    const total = (state.user.deposit_balance || 0) + (state.user.winning_balance || 0);
    walletTotal.textContent = `₹${total}`;
    depBal.textContent = `₹${state.user.deposit_balance || 0}`;
    winBal.textContent = `₹${state.user.winning_balance || 0}`;
    localStorage.setItem("ap_user", JSON.stringify(state.user));
  } else {
    loginBtn.textContent = "Login";
    walletTotal.textContent = "₹0";
  }
}

async function loadTournaments() {
  try {
    const res = await fetch("/api/tournaments");
    const data = await res.json();
    state.tournaments = data.ok ? data.tournaments : FALLBACK_TOURNAMENTS;
  } catch {
    state.tournaments = FALLBACK_TOURNAMENTS;
  }
  renderTournaments();
  renderSettleSelect();
}

function renderTournaments() {
  const list = document.getElementById("tournamentList");
  const items = state.filter === "ALL"
    ? state.tournaments
    : state.tournaments.filter((t) => t.game === state.filter);

  list.innerHTML = items.map((t) => {
    const pct = Math.min(100, Math.round((t.filled_slots / t.max_slots) * 100));
    const isFree = t.is_welcome_free === 1;
    return `
      <article class="t-card ${isFree ? "free-highlight" : ""}">
        <div class="t-top">
          <div>
            <div class="t-game">${t.game} • ${t.mode}</div>
            <h3 class="t-title">${t.title}</h3>
          </div>
          <span class="t-fee ${isFree ? "free" : ""}">${isFree ? "₹0 FREE" : `₹${t.entry_fee}`}</span>
        </div>
        <div class="t-metrics">
          <div><span>Prize Pool</span><strong>₹${t.prize_pool}</strong></div>
          <div><span>Commission</span><strong>${t.commission_pct}%</strong></div>
          <div><span>Starts</span><strong>${t.starts_at}</strong></div>
        </div>
        <div class="progress-wrap"><div class="progress-bar" style="width:${pct}%"></div></div>
        <div class="t-footer">
          <span class="slots-txt">${t.filled_slots} / ${t.max_slots} Players Joined</span>
          <button class="btn-primary" onclick="openJoin(${t.id})">${isFree ? "Claim Free Slot" : "Join Now"}</button>
        </div>
      </article>
    `;
  }).join("");
}

function renderSettleSelect() {
  const sel = document.getElementById("settleSelect");
  sel.innerHTML = state.tournaments.map((t) =>
    `<option value="${t.id}">${t.title} (Pool ₹${t.prize_pool}, Fee ${t.commission_pct}%)</option>`
  ).join("");
}

window.openJoin = (id) => {
  if (!state.user) {
    document.getElementById("loginModal").classList.remove("hidden");
    return;
  }
  const t = state.tournaments.find((x) => x.id === id);
  state.selectedTournament = t;
  document.getElementById("joinTitle").textContent = t.title;
  document.getElementById("joinMeta").textContent = `${t.game} (${t.mode}) • Entry: ${t.is_welcome_free ? "₹0 Welcome Free" : `₹${t.entry_fee}`}`;
  document.getElementById("joinModal").classList.remove("hidden");
};

document.getElementById("gameFilters").addEventListener("click", (e) => {
  if (!e.target.classList.contains("tab")) return;
  document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
  e.target.classList.add("active");
  state.filter = e.target.dataset.game;
  renderTournaments();
});

document.getElementById("loginBtn").onclick = () => document.getElementById("loginModal").classList.remove("hidden");
document.getElementById("cancelLoginBtn").onclick = () => document.getElementById("loginModal").classList.add("hidden");
document.getElementById("walletBtn").onclick = () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  document.getElementById("walletModal").classList.remove("hidden");
};
document.getElementById("closeWalletBtn").onclick = () => document.getElementById("walletModal").classList.add("hidden");
document.getElementById("cancelJoinBtn").onclick = () => document.getElementById("joinModal").classList.add("hidden");

document.getElementById("confirmLoginBtn").onclick = async () => {
  const phone = document.getElementById("phoneInput").value.trim();
  const username = document.getElementById("usernameInput").value.trim();
  if (phone.length < 10) return toast("Enter a valid 10-digit phone number");
  const fp = btoa(navigator.userAgent + screen.width + screen.height).slice(0, 24);

  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, username, device_fp: fp })
    });
    const data = await res.json();
    if (!data.ok) return toast(data.error);
    state.user = data.user;
  } catch {
    state.user = { id: 1, phone, username: username || `Player_${phone.slice(-4)}`, deposit_balance: 100, winning_balance: 0, free_match_used: 0 };
  }
  syncUserUI();
  document.getElementById("loginModal").classList.add("hidden");
  toast("Logged in! ₹0 Welcome Match ready.");
};

document.getElementById("confirmJoinBtn").onclick = async () => {
  const game_uid = document.getElementById("gameUidInput").value.trim();
  if (!game_uid) return toast("Enter your In-Game UID");
  const t = state.selectedTournament;

  try {
    const res = await fetch("/api/tournaments/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: state.user.id, tournament_id: t.id, game_uid })
    });
    const data = await res.json();
    if (!data.ok) return toast(data.error);
    state.user = data.user;
    t.filled_slots = data.filled_slots;
  } catch {
    if (t.is_welcome_free && state.user.free_match_used) return toast("Free ₹0 match already used!");
    if (!t.is_welcome_free && state.user.deposit_balance < t.entry_fee) return toast("Low balance! Add cash.");
    if (t.is_welcome_free) state.user.free_match_used = 1;
    else state.user.deposit_balance -= t.entry_fee;
    t.filled_slots += 1;
  }

  syncUserUI();
  renderTournaments();
  document.getElementById("joinModal").classList.add("hidden");
  toast("Slot Confirmed! Room ID drops 10 mins before match.");
};

document.getElementById("depositBtn").onclick = async () => {
  const amount = Number(document.getElementById("depositAmt").value);
  try {
    const res = await fetch("/api/wallet/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: state.user.id, amount })
    });
    const data = await res.json();
    if (!data.ok) return toast(data.error);
    state.user = data.user;
  } catch {
    state.user.deposit_balance += amount;
  }
  syncUserUI();
  toast(`₹${amount} added to Deposit Balance!`);
};

document.getElementById("withdrawBtn").onclick = async () => {
  const amount = Number(document.getElementById("withdrawAmt").value);
  const upi_id = document.getElementById("upiInput").value.trim();
  if (!upi_id.includes("@")) return toast("Enter a valid UPI ID");
  try {
    const res = await fetch("/api/wallet/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: state.user.id, amount, upi_id })
    });
    const data = await res.json();
    if (!data.ok) return toast(data.error);
    state.user = data.user;
  } catch {
    if (state.user.winning_balance < amount) return toast("Insufficient winning balance");
    state.user.winning_balance -= amount;
  }
  syncUserUI();
  toast(`₹${amount} withdrawal queued to ${upi_id}`);
};

document.getElementById("settleBtn").onclick = async () => {
  if (!state.user) return toast("Login first to test settlement!");
  const tid = Number(document.getElementById("settleSelect").value);
  const t = state.tournaments.find((x) => x.id === tid);
  let resData;
  try {
    const res = await fetch("/api/admin/settle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tournament_id: tid, winner_user_id: state.user.id })
    });
    resData = await res.json();
  } catch {
    const commission = Math.round((t.prize_pool * t.commission_pct) / 100);
    const payout = t.prize_pool - commission;
    state.user.winning_balance += payout;
    resData = { ok: true, gross_prize: t.prize_pool, commission_taken: commission, winner_payout: payout };
  }

  if (resData.ok) {
    const out = document.getElementById("settleOutput");
    out.innerHTML = `<strong>Settled!</strong> Gross Pool: ₹${resData.gross_prize} • <strong>Your Commission: ₹${resData.commission_taken}</strong> • Winner Credited: ₹${resData.winner_payout}`;
    out.classList.remove("hidden");
    syncUserUI();
  }
};

syncUserUI();
loadTournaments();
