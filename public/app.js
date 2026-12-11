if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const state = {
  user: JSON.parse(localStorage.getItem("ap_user") || "null"),
  tournaments: [],
  filter: "ALL",
  selectedTournament: null,
  confirmationResult: null
};

const hasFirebase = Boolean(
  window.FIREBASE_CONFIG &&
  window.FIREBASE_CONFIG.apiKey &&
  !window.FIREBASE_CONFIG.apiKey.includes("REPLACE_WITH")
);

if (hasFirebase && window.firebase) {
  firebase.initializeApp(window.FIREBASE_CONFIG);
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3200);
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
    state.tournaments = data.ok ? data.tournaments : [];
  } catch {
    state.tournaments = [];
  }
  renderTournaments();
}

function renderTournaments() {
  const list = document.getElementById("tournamentList");
  const items = state.filter === "ALL"
    ? state.tournaments
    : state.tournaments.filter((t) => t.game === state.filter);

  if (!items.length) {
    list.innerHTML = `<div class="t-card"><p class="muted">No tournaments available right now.</p></div>`;
    return;
  }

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
          <span class="slots-txt">${t.filled_slots} / ${t.max_slots} Joined</span>
          <div style="display:flex; gap:8px;">
            ${t.room_ready ? `<button class="btn-ghost" onclick="viewRoom(${t.id})">Room ID</button>` : ""}
            <button class="btn-primary" onclick="openJoin(${t.id})">${isFree ? "Claim Free" : "Join Now"}</button>
          </div>
        </div>
      </article>
    `;
  }).join("");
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

window.viewRoom = async (id) => {
  if (!state.user) return toast("Login first to view Room ID");
  const res = await fetch(`/api/tournaments/room?tournament_id=${id}&user_id=${state.user.id}`);
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  document.getElementById("roomDetailsText").innerHTML =
    `<strong>Room ID:</strong> ${data.room_id}<br/><strong>Password:</strong> ${data.room_password || "No Password"}`;
  document.getElementById("roomModal").classList.remove("hidden");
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
document.getElementById("closeRoomBtn").onclick = () => document.getElementById("roomModal").classList.add("hidden");

async function completeBackendLogin(phone, username, firebase_id_token = null) {
  const fp = btoa(navigator.userAgent + screen.width + screen.height).slice(0, 24);
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, username, device_fp: fp, firebase_id_token })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  document.getElementById("loginModal").classList.add("hidden");
  toast("Verified & Logged in!");
}

document.getElementById("sendOtpBtn").onclick = async () => {
  const phone = document.getElementById("phoneInput").value.trim();
  const username = document.getElementById("usernameInput").value.trim();
  if (phone.length < 10) return toast("Enter a valid 10-digit phone number");

  if (!hasFirebase) {
    // Fallback until Firebase keys are added in public/firebase-config.js
    return completeBackendLogin(phone, username);
  }

  try {
    if (!window.recaptchaVerifier) {
      window.recaptchaVerifier = new firebase.auth.RecaptchaVerifier("recaptcha-container", { size: "invisible" });
    }
    const fullPhone = phone.startsWith("+") ? phone : `+91${phone}`;
    state.confirmationResult = await firebase.auth().signInWithPhoneNumber(fullPhone, window.recaptchaVerifier);
    document.getElementById("otpSection").classList.remove("hidden");
    document.getElementById("sendOtpBtn").classList.add("hidden");
    document.getElementById("verifyOtpBtn").classList.remove("hidden");
    toast("OTP sent to +91" + phone);
  } catch (e) {
    toast(e.message || "Failed to send OTP");
  }
};

document.getElementById("verifyOtpBtn").onclick = async () => {
  const code = document.getElementById("otpInput").value.trim();
  const phone = document.getElementById("phoneInput").value.trim();
  const username = document.getElementById("usernameInput").value.trim();
  if (!code || code.length < 6) return toast("Enter 6-digit OTP");

  try {
    const cred = await state.confirmationResult.confirm(code);
    const idToken = await cred.user.getIdToken();
    await completeBackendLogin(phone, username, idToken);
  } catch (e) {
    toast(e.message || "Invalid OTP");
  }
};

document.getElementById("confirmJoinBtn").onclick = async () => {
  const game_uid = document.getElementById("gameUidInput").value.trim();
  if (!game_uid) return toast("Enter your In-Game UID");
  const t = state.selectedTournament;

  const res = await fetch("/api/tournaments/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: state.user.id, tournament_id: t.id, game_uid })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);

  state.user = data.user;
  t.filled_slots = data.filled_slots;
  syncUserUI();
  renderTournaments();
  document.getElementById("joinModal").classList.add("hidden");
  toast("Slot Confirmed! Room ID drops 10 mins before match.");
};

document.getElementById("depositBtn").onclick = async () => {
  const amount = Number(document.getElementById("depositAmt").value);
  const res = await fetch("/api/wallet/deposit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: state.user.id, amount })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  toast(`₹${amount} added!`);
};

document.getElementById("withdrawBtn").onclick = async () => {
  const amount = Number(document.getElementById("withdrawAmt").value);
  const upi_id = document.getElementById("upiInput").value.trim();
  const res = await fetch("/api/wallet/withdraw", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: state.user.id, amount, upi_id })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  toast(`₹${amount} withdrawal queued to ${upi_id}`);
};

syncUserUI();
loadTournaments();
