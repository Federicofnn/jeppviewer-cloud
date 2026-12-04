-- JeppViewer Cloud — schema D1
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  pass TEXT NOT NULL,
  salt TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS codes (
  email TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS trackers (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE INDEX IF NOT EXISTS trackers_user ON trackers(user_id);

CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT PRIMARY KEY,
  simbrief TEXT,
  callsign TEXT,
  aircraft TEXT,
  reg TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS flights (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  callsign TEXT,
  dep TEXT,
  arr TEXT,
  aircraft TEXT,
  reg TEXT,
  photo TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  last_at INTEGER,
  lat REAL, lon REAL, alt INTEGER, gs INTEGER, hdg INTEGER,
  distance REAL NOT NULL DEFAULT 0,
  max_alt INTEGER NOT NULL DEFAULT 0,
  ground_since INTEGER,
  points INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS flights_user ON flights(user_id, started_at);
CREATE INDEX IF NOT EXISTS flights_open ON flights(user_id, ended_at);

CREATE TABLE IF NOT EXISTS positions (
  flight_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  lat REAL, lon REAL, alt INTEGER, gs INTEGER, hdg INTEGER, vsi INTEGER
);
CREATE INDEX IF NOT EXISTS positions_flight ON positions(flight_id, ts);
