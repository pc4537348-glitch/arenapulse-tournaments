if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const state = {
  user: JSON.parse(localStorage.getItem("ap_user") || "null"),
  tournaments: [],
  filter: "ALL",
  selectedTournament: null
};

const hasFirebase = Boolean(
  window.FIREBASE_CONFIG &&
  window.FIREBASE_CONFIG.apiKey &&
  !window.FIREBASE_CONFIG.apiKey.includes("REPLACE_WITH")
);

if (hasFirebase && window.firebase) {
  firebase.initializeApp(window.FIREBASE_CONFIG);
  firebase.auth().getRedirectResult().then((result) => {
    if (result && result.user) {
      result.user.getIdToken().then((idToken) => {
        completeGoogleLogin(result.user.email, result.user.displayName, idToken);
      });
    }
  }).catch(() => {});
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3200);
}

function syncUserUI() {
  const loginBtn = document.getElementById("loginBtn");
  const winsBadge = document.getElementById("winsBadge");
  const profileWins = document.getElementById("profileWins");
  const profileRewards = document.getElementById("profileRewards");
  const profileIdentity = document.getElementById("profileIdentity");

  if (state.user) {
    const wins = state.user.free_match_used || 0;
    const rewards = state.user.winning_balance || 0;
    loginBtn.textContent = state.user.username;
    winsBadge.textContent = `${wins} ${wins === 1 ? "Win" : "Wins"}`;
    profileWins.textContent = String(wins);
    profileRewards.textContent = `₹${rewards}`;
    profileIdentity.textContent = `${state.user.username} • ${state.user.phone}`;
    localStorage.setItem("ap_user", JSON.stringify(state.user));
  } else {
    loginBtn.textContent = "Login";
    winsBadge.textContent = "0 Wins";
    profileWins.textContent = "0";
    profileRewards.textContent = "₹0";
    profileIdentity.textContent = "";
    localStorage.removeItem("ap_user");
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
    list.innerHTML = `<div class="t-card"><p class="muted">No free tournaments available right now.</p></div>`;
    return;
  }

  list.innerHTML = items.map((t) => {
    const pct = Math.min(100, Math.round((t.filled_slots / t.max_slots) * 100));
    const prizeText = Number(t.prize_pool) > 0 ? `₹${t.prize_pool}` : "Trophy";
    return `
      <article class="t-card">
        <div class="t-top">
          <div>
            <div class="t-game">${t.game} • ${t.mode}</div>
            <h3 class="t-title">${t.title}</h3>
          </div>
          <span class="t-fee">FREE</span>
        </div>
        <div class="t-metrics">
          <div><span>Reward</span><strong>${prizeText}</strong></div>
          <div><span>Format</span><strong>${t.mode}</strong></div>
          <div><span>Starts</span><strong>${t.starts_at}</strong></div>
        </div>
        <div class="progress-wrap"><div class="progress-bar" style="width:${pct}%"></div></div>
        <div class="t-footer">
          <span class="slots-txt">${t.filled_slots} / ${t.max_slots} Joined</span>
          <div style="display:flex; gap:8px;">
            ${t.room_ready ? `<button class="btn-ghost" onclick="viewRoom(${t.id})">Room ID</button>` : ""}
            <button class="btn-primary" onclick="openJoin(${t.id})">Join Free</button>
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
  document.getElementById("joinMeta").textContent = `${t.game} (${t.mode}) • Entry: FREE (₹0)`;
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

document.getElementById("loginBtn").onclick = () => {
  if (state.user) {
    document.getElementById("profileModal").classList.remove("hidden");
  } else {
    document.getElementById("loginModal").classList.remove("hidden");
  }
};
document.getElementById("cancelLoginBtn").onclick = () => document.getElementById("loginModal").classList.add("hidden");
document.getElementById("profileBtn").onclick = () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  document.getElementById("profileModal").classList.remove("hidden");
};
document.getElementById("closeProfileBtn").onclick = () => document.getElementById("profileModal").classList.add("hidden");
document.getElementById("cancelJoinBtn").onclick = () => document.getElementById("joinModal").classList.add("hidden");
document.getElementById("closeRoomBtn").onclick = () => document.getElementById("roomModal").classList.add("hidden");

document.getElementById("logoutBtn").onclick = async () => {
  if (hasFirebase && window.firebase) await firebase.auth().signOut().catch(() => {});
  state.user = null;
  syncUserUI();
  renderTournaments();
  document.getElementById("profileModal").classList.add("hidden");
  toast("Logged out");
};

async function completeGoogleLogin(email, displayName, firebase_id_token) {
  const customTag = document.getElementById("usernameInput").value.trim();
  const fp = btoa(navigator.userAgent + screen.width + screen.height).slice(0, 24);
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      username: customTag || displayName,
      device_fp: fp,
      firebase_id_token
    })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  renderTournaments();
  document.getElementById("loginModal").classList.add("hidden");
  toast("Signed in with Google!");
}

document.getElementById("googleSignInBtn").onclick = async () => {
  if (!hasFirebase || !window.firebase) {
    return toast("Firebase config missing!");
  }
  const provider = new firebase.auth.GoogleAuthProvider();
  try {
    const result = await firebase.auth().signInWithPopup(provider);
    const idToken = await result.user.getIdToken();
    await completeGoogleLogin(result.user.email, result.user.displayName, idToken);
  } catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/cancelled-popup-request") {
      await firebase.auth().signInWithRedirect(provider);
    } else {
      toast(e.message || "Google Sign-In failed");
    }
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
  toast("Free Slot Confirmed! Room ID drops 10 mins before match.");
};

syncUserUI();
loadTournaments();
