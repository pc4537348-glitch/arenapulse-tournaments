-- ArenaPulse D1 (SQLite) Schema
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  device_fp TEXT,
  free_match_used INTEGER NOT NULL DEFAULT 0, -- 0 = ₹0 welcome match available, 1 = used
  deposit_balance INTEGER NOT NULL DEFAULT 0, -- in INR
  winning_balance INTEGER NOT NULL DEFAULT 0, -- withdrawable INR
  kyc_verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tournaments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  game TEXT NOT NULL, -- 'Free Fire', 'BGMI', 'CODM'
  mode TEXT NOT NULL, -- 'Solo', 'Duo', 'Squad'
  entry_fee INTEGER NOT NULL DEFAULT 0, -- 0 for welcome free match
  is_welcome_free INTEGER NOT NULL DEFAULT 0,
  prize_pool INTEGER NOT NULL,
  commission_pct INTEGER NOT NULL DEFAULT 15,
  max_slots INTEGER NOT NULL DEFAULT 48,
  filled_slots INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT NOT NULL,
  room_id TEXT,
  room_password TEXT,
  status TEXT NOT NULL DEFAULT 'upcoming' -- 'upcoming', 'live', 'completed'
);

CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  game TEXT NOT NULL,
  game_uid TEXT NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tournament_id, user_id),
  UNIQUE(tournament_id, game_uid) -- Prevents same Free Fire / BGMI UID joining twice
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  tx_type TEXT NOT NULL, -- 'deposit', 'entry_fee', 'winning_credit', 'platform_commission', 'withdraw'
  amount INTEGER NOT NULL,
  meta TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
