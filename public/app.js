if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const state = {
  user: JSON.parse(localStorage.getItem("ap_user") || "null"),
  tournaments: [],
  filter: "ALL",
  view: "tournaments",
  lbTab: "kills",
  leaderboard: { top_kills: [], top_exchange: [] },
  prizeRules: { per_kill: 1, top_label: "Top 5", top_coins: 10, first_coins: 30, daily_checkin: 5, referral_coins: 10 },
  checkedInToday: false,
  checkinStreak: 0,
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

const urlRef = new URLSearchParams(window.location.search).get("ref");
if (urlRef) localStorage.setItem("ap_pending_ref", urlRef.trim().toUpperCase());
const refInputEl = document.getElementById("refCodeInput");
if (refInputEl && localStorage.getItem("ap_pending_ref")) {
  refInputEl.value = localStorage.getItem("ap_pending_ref");
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3200);
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  document.getElementById("viewTournaments").classList.toggle("hidden", view !== "tournaments");
  document.getElementById("viewShop").classList.toggle("hidden", view !== "shop");
  document.getElementById("viewLeaderboard").classList.toggle("hidden", view !== "leaderboard");

  if (view === "shop") { loadShop(); if (state.user) refreshUserProfile(); }
  if (view === "leaderboard") loadLeaderboard();
}

function syncUserUI() {
  const loginBtn = document.getElementById("loginBtn");
  const coinsBadge = document.getElementById("coinsBadge");
  const shopCoins = document.getElementById("shopCoins");
  const profileCoins = document.getElementById("profileCoins");
  const profileWins = document.getElementById("profileWins");
  const profileIdentity = document.getElementById("profileIdentity");

  if (state.user) {
    const coins = state.user.winning_balance || 0;
    const wins = state.user.free_match_used || 0;
    loginBtn.textContent = state.user.username;
    coinsBadge.textContent = `${coins} Coins`;
    shopCoins.textContent = `${coins} Coins`;
    profileCoins.textContent = String(coins);
    profileWins.textContent = String(wins);
    profileIdentity.textContent = `${state.user.username} • ${state.user.phone}`;
    localStorage.setItem("ap_user", JSON.stringify(state.user));
  } else {
    loginBtn.textContent = "Login";
    coinsBadge.textContent = "0 Coins";
    shopCoins.textContent = "0 Coins";
    profileCoins.textContent = "0";
    profileWins.textContent = "0";
    profileIdentity.textContent = "";
    localStorage.removeItem("ap_user");
  }
}

async function refreshUserProfile() {
  if (!state.user) return;
  try {
    const res = await fetch(`/api/user/profile?user_id=${state.user.id}`);
    const data = await res.json();
    if (data.ok && data.user) {
      state.user = data.user;
      state.checkedInToday = Boolean(data.checked_in_today);
      state.checkinStreak = Number(data.checkin_streak || 0);
      if (data.daily_checkin_coins) state.prizeRules.daily_checkin = data.daily_checkin_coins;
      syncUserUI();
      syncCheckinUI();
      syncReferUI();
      renderRedeemHistory(data.redeems || []);
    }
  } catch {}
}

function renderRedeemHistory(items) {
  const box = document.getElementById("myRedeemHistory");
  if (!items.length) {
    box.innerHTML = `<span class="muted" style="font-size:0.8rem;">No redeem requests yet.</span>`;
    return;
  }
  box.innerHTML = items.map((r) => {
    let info = {};
    try { info = JSON.parse(r.meta || "{}"); } catch {}
    const status = r.tx_type === "redeem_delivered" ? "delivered" : r.tx_type === "redeem_rejected" ? "rejected" : "pending";
    const note = info.note ? ` • ${info.note}` : "";
    return `
      <div class="redeem-item">
        <div>
          <strong>${info.item_name || "Reward"}</strong>
          <span>${Math.abs(r.amount)} Coins • ${info.target || ""}${note}</span>
        </div>
        <span class="hist-pill hist-${status}">${status}</span>
      </div>
    `;
  }).join("");
}

window.redeemItem = async (item_id, cost, item_name) => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  const target = document.getElementById("redeemTargetInput").value.trim();
  if (!target) return toast("Enter your Game UID or Email first!");
  const res = await fetch("/api/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: state.user.id, item_id, target })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  renderRedeemHistory(data.redeems || []);
  toast(`Redeemed ${item_name}! Admin will deliver soon.`);
};

async function loadLeaderboard() {
  const box = document.getElementById("leaderboardList");
  box.innerHTML = `<div class="t-card"><p class="muted">Loading leaderboard...</p></div>`;
  try {
    const res = await fetch("/api/leaderboard");
    const data = await res.json();
    if (data.ok) {
      state.leaderboard.top_kills = data.top_kills || [];
      state.leaderboard.top_exchange = data.top_exchange || [];
    }
  } catch {}
  renderLeaderboard();
}

function renderLeaderboard() {
  const box = document.getElementById("leaderboardList");
  const rows = state.lbTab === "kills" ? state.leaderboard.top_kills : state.leaderboard.top_exchange;
  if (!rows.length) {
    box.innerHTML = `<div class="t-card"><p class="muted">No rankings yet. Play matches &amp; redeem coins to top the board!</p></div>`;
    return;
  }
  box.innerHTML = rows.map((r, i) => {
    const rankCls = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
    const val = state.lbTab === "kills" ? `${r.total_kills} Kills` : `${r.total_exchanged} 🪙`;
    const sub = state.lbTab === "kills" ? `${r.wins || 0} Wins` : `Exchanged`;
    return `
      <div class="lb-row">
        <div style="display:flex; align-items:center; gap:10px;">
          <div class="lb-rank ${rankCls}">#${i + 1}</div>
          <div>
            <strong style="display:block; color:#f8fafc; font-size:0.92rem;">${r.username}</strong>
            <span style="font-size:0.75rem; color:#94a3b8;">${sub}</span>
          </div>
        </div>
        <strong style="color:#00e5ff; font-size:0.95rem;">${val}</strong>
      </div>
    `;
  }).join("");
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
          <div><span>Per Kill</span><strong>${state.prizeRules.per_kill} 🪙</strong></div>
          <div><span>${state.prizeRules.top_label} / 1st</span><strong>${state.prizeRules.top_coins} / ${state.prizeRules.first_coins} 🪙</strong></div>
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

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

document.getElementById("gameFilters").addEventListener("click", (e) => {
  if (!e.target.classList.contains("tab")) return;
  document.querySelectorAll("#gameFilters .tab").forEach((b) => b.classList.remove("active"));
  e.target.classList.add("active");
  state.filter = e.target.dataset.game;
  renderTournaments();
});

document.getElementById("lbFilters").addEventListener("click", (e) => {
  if (!e.target.classList.contains("tab")) return;
  document.querySelectorAll("#lbFilters .tab").forEach((b) => b.classList.remove("active"));
  e.target.classList.add("active");
  state.lbTab = e.target.dataset.lb;
  renderLeaderboard();
});

document.getElementById("loginBtn").onclick = () => {
  if (state.user) {
    document.getElementById("profileModal").classList.remove("hidden");
    refreshUserProfile();
  } else {
    document.getElementById("loginModal").classList.remove("hidden");
  }
};
document.getElementById("cancelLoginBtn").onclick = () => document.getElementById("loginModal").classList.add("hidden");
document.getElementById("profileBtn").onclick = () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  switchView("shop");
};
document.getElementById("goShopBtn").onclick = () => {
  document.getElementById("profileModal").classList.add("hidden");
  switchView("shop");
};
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
      firebase_id_token,
      ref_code: (document.getElementById("refCodeInput")?.value || localStorage.getItem("ap_pending_ref") || "").trim()
    })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  syncUserUI();
  renderTournaments();
  document.getElementById("loginModal").classList.add("hidden");
  localStorage.removeItem("ap_pending_ref");
  syncReferUI();
  toast(data.referral_bonus ? `Signed in! +${data.referral_bonus} Referral Coins added!` : "Signed in with Google!");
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

async function loadShop() {
  const box = document.getElementById("redeemCatalog");
  try {
    const res = await fetch("/api/shop");
    const data = await res.json();
    const items = data.ok ? data.items : [];
    if (!items.length) {
      box.innerHTML = `<p class="muted">No items in shop right now.</p>`;
      return;
    }
    box.innerHTML = items.map((item) => `
      <div class="redeem-item">
        <div style="display:flex; align-items:center; gap:10px;">
          <img src="${item.icon || "/icons/reward-play.png"}" alt="${item.name}" style="width:48px; height:48px; border-radius:10px; object-fit:cover; flex-shrink:0;" />
          <div>
            <strong>${item.name}</strong>
            <span>${item.cost} Coins</span>
          </div>
        </div>
        <button class="btn-primary" style="padding:8px 14px; font-size:0.82rem;" onclick="redeemItem('${item.id}', ${item.cost}, '${item.name.replace(/'/g, "\'")}')">Redeem</button>
      </div>
    `).join("");
  } catch {
    box.innerHTML = `<p class="muted">Failed to load shop.</p>`;
  }
}

async function loadPrizeRules() {
  try {
    const res = await fetch("/api/prize-rules");
    const data = await res.json();
    if (data.ok && data.rules) {
      state.prizeRules = data.rules;
      const r = data.rules;
      document.getElementById("statKill").textContent = `${r.per_kill} ${r.per_kill === 1 ? "Coin" : "Coins"}`;
      document.getElementById("statTop").textContent = `${r.top_coins} ${r.top_coins === 1 ? "Coin" : "Coins"}`;
      document.getElementById("statTopLbl").textContent = r.top_label;
      document.getElementById("statFirst").textContent = `${r.first_coins} ${r.first_coins === 1 ? "Coin" : "Coins"}`;
      syncCheckinUI();
      document.getElementById("heroPrizeDesc").textContent =
        `Join ₹0 Free Fire, BGMI & CODM tournaments! Earn ${r.per_kill} Coin/Kill, ${r.top_coins} Coins in ${r.top_label} & ${r.first_coins} Coins for 1st Place.`;
      renderTournaments();
    }
  } catch {}
}

function syncCheckinUI() {
  const btn = document.getElementById("checkinBtn");
  const sub = document.getElementById("checkinSub");
  const coins = state.prizeRules.daily_checkin || 5;
  if (state.user && state.checkedInToday) {
    btn.textContent = "✅ Claimed";
    btn.disabled = true;
    btn.style.opacity = "0.65";
    sub.textContent = `Streak: 🔥 ${state.checkinStreak} ${state.checkinStreak === 1 ? "Day" : "Days"} • Come back tomorrow!`;
  } else {
    btn.textContent = `Claim +${coins} 🪙`;
    btn.disabled = false;
    btn.style.opacity = "1";
    sub.textContent = state.checkinStreak > 0
      ? `Streak: 🔥 ${state.checkinStreak} Days • Tap to claim today!`
      : `Claim +${coins} free ArenaCoins every day!`;
  }
}

document.getElementById("checkinBtn").onclick = async () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  const res = await fetch("/api/checkin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: state.user.id })
  });
  const data = await res.json();
  if (!data.ok) return toast(data.error);
  state.user = data.user;
  state.checkedInToday = true;
  state.checkinStreak = data.checkin_streak;
  syncUserUI();
  syncCheckinUI();
  toast(`+${data.coins_earned} Daily Check-In Coins! Streak: ${data.checkin_streak} Day(s)`);
};

let activeAdsConfig = null;

async function loadAds() {
  try {
    const res = await fetch("/api/ads");
    const data = await res.json();
    if (!data.ok || !data.ads || !data.ads.enabled) return;
    const ads = data.ads;
    activeAdsConfig = ads;

    if (ads.reward_url) {
      document.getElementById("watchAdBar").classList.remove("hidden");
      document.getElementById("watchAdBtn").textContent = `Watch +${ads.reward_coins || 2} 🪙`;
      document.getElementById("watchAdSub").textContent = `Tap to view & earn +${ads.reward_coins || 2} Coins (up to ${ads.daily_ad_limit || 5}/day)`;
    }

    const slot = document.getElementById("adSlot");
    if (ads.ad_html) {
      slot.classList.remove("hidden");
      slot.innerHTML = ads.ad_html;
      slot.querySelectorAll("script").forEach((oldScript) => {
        const s = document.createElement("script");
        Array.from(oldScript.attributes).forEach((a) => s.setAttribute(a.name, a.value));
        s.text = oldScript.text;
        oldScript.parentNode.replaceChild(s, oldScript);
      });
    } else if (ads.sponsor_title && ads.sponsor_link) {
      slot.classList.remove("hidden");
      slot.innerHTML = `
        <a class="sponsor-card" href="${ads.sponsor_link}" target="_blank" rel="noopener">
          <div style="display:flex; align-items:center; gap:10px;">
            ${ads.sponsor_img ? `<img src="${ads.sponsor_img}" alt="Sponsor" style="width:44px; height:44px; border-radius:10px; object-fit:cover;" />` : `<span>📢</span>`}
            <div>
              <span style="font-size:0.68rem; color:#94a3b8; text-transform:uppercase;">Sponsored</span>
              <strong style="display:block; font-size:0.88rem;">${ads.sponsor_title}</strong>
            </div>
          </div>
          <span class="btn-ghost" style="padding:6px 10px; font-size:0.78rem;">Visit →</span>
        </a>
      `;
    }
  } catch {}
}

document.getElementById("watchAdBtn").onclick = () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  if (!activeAdsConfig || !activeAdsConfig.reward_url) return;
  window.open(activeAdsConfig.reward_url, "_blank", "noopener");
  const btn = document.getElementById("watchAdBtn");
  btn.disabled = true;
  btn.textContent = "Verifying...";
  setTimeout(async () => {
    const res = await fetch("/api/ads/reward", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: state.user.id })
    });
    const data = await res.json();
    btn.disabled = false;
    btn.textContent = `Watch +${activeAdsConfig.reward_coins || 2} 🪙`;
    if (!data.ok) return toast(data.error);
    state.user = data.user;
    syncUserUI();
    toast(`+${data.coins_earned} Bonus Coins! (${data.remaining} left today)`);
  }, 4000);
};

window.openPolicy = (type) => {
  const t = document.getElementById("policyTitle");
  const b = document.getElementById("policyBody");
  if (type === "privacy") {
    t.textContent = "Privacy Policy";
    b.textContent = "ArenaPulse uses Google Sign-In solely to authenticate players and track tournament registrations, ArenaCoins, and reward redemptions. Third-party ad networks (such as Google AdSense or ad partners) may use cookies to serve relevant ads.";
  } else if (type === "terms") {
    t.textContent = "Terms of Use";
    b.textContent = "All tournaments on ArenaPulse are 100% free to enter (₹0). Players must use their genuine In-Game UID and follow fair-play rules. Cheating or multiple accounts result in disqualification.";
  } else {
    t.textContent = "Contact Us";
    b.textContent = "For tournament support, reward inquiries, or sponsorship/advertising partnerships, contact the ArenaPulse admin team via our official support channels.";
  }
  document.getElementById("policyModal").classList.remove("hidden");
};
document.getElementById("closePolicyBtn").onclick = () => document.getElementById("policyModal").classList.add("hidden");

function syncReferUI() {
  const lbl = document.getElementById("referCoinsLbl");
  const sub = document.getElementById("referSub");
  const rc = state.prizeRules.referral_coins || 10;
  if (lbl) lbl.textContent = `+${rc} 🪙`;
  if (sub) {
    sub.textContent = state.user
      ? `Your Code: AP${state.user.id} • Invite & both earn +${rc} 🪙`
      : `Invite friends & both earn +${rc} ArenaCoins!`;
  }
}

document.getElementById("referShareBtn").onclick = async () => {
  if (!state.user) return document.getElementById("loginModal").classList.remove("hidden");
  const code = `AP${state.user.id}`;
  const rc = state.prizeRules.referral_coins || 10;
  const link = `${window.location.origin}/?ref=${code}`;
  const msg = `Join free Free Fire & BGMI tournaments on ArenaPulse! Use my code ${code} to get +${rc} bonus ArenaCoins: ${link}`;
  if (navigator.share) {
    try { await navigator.share({ title: "ArenaPulse Free Tournaments", text: msg, url: link }); return; } catch {}
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
};

const escH = (s) => String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
let spTimer = null;
async function loadSupportMessages(){
  if(!state.user) return;
  const r = await (await fetch(`/api/support/messages?user_id=${state.user.id}`)).json();
  if(!r.ok) return;
  const box = document.getElementById("supportMessages"), ms = r.messages || [];
  box.innerHTML = ms.length ? ms.map(m => `<div class="chat-msg ${m.sender==="admin"?"admin":"user"}">${escH(m.text)}<span class="chat-meta">${m.sender==="admin"?"Admin":"You"}</span></div>`).join("") : `<p class="muted" style="margin:auto;">No messages yet. Say hi!</p>`;
  box.scrollTop = box.scrollHeight;
}
document.getElementById("supportFab").onclick = () => { if(!state.user) return document.getElementById("loginModal").classList.remove("hidden"); document.getElementById("supportModal").classList.remove("hidden"); loadSupportMessages(); clearInterval(spTimer); spTimer = setInterval(loadSupportMessages, 8000); };
document.getElementById("closeSupportBtn").onclick = () => { document.getElementById("supportModal").classList.add("hidden"); clearInterval(spTimer); };
document.getElementById("sendSupportBtn").onclick = async () => {
  const inp = document.getElementById("supportInput"), text = inp.value.trim(); if(!text || !state.user) return;
  const r = await (await fetch("/api/support/send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({user_id:state.user.id,text})})).json();
  if(!r.ok) return toast(r.error); inp.value = ""; loadSupportMessages();
};
syncUserUI();
syncCheckinUI();
syncReferUI();
loadPrizeRules();
loadAds();
loadTournaments();
loadShop();
if (state.user) refreshUserProfile();


(function(){
  const c = (new URLSearchParams(location.search).get("ref") || "").trim().toUpperCase();
  if (!c || state.user) return;
  localStorage.setItem("ap_pending_ref", c);
  const ri = document.getElementById("refCodeInput"); if (ri) ri.value = c;
  if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return;
  const m = document.getElementById("refDlModal"), codeEl = document.getElementById("refDlCode");
  if (!m || !codeEl) return;
  codeEl.textContent = c;
  m.classList.remove("hidden");
  document.getElementById("refDlBtn").onclick = () => {
    navigator.clipboard?.writeText(c).catch(() => {});
    toast("Code " + c + " copied! Install APK & paste at Login.");
    location.href = "/ArenaPulse.apk";
  };
  document.getElementById("refWebBtn").onclick = () => m.classList.add("hidden");
})();
