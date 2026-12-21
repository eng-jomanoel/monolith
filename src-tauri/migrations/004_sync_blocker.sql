CREATE TABLE IF NOT EXISTS blocker_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  dry_run INTEGER NOT NULL DEFAULT 1,
  soft_warning_time TEXT NOT NULL DEFAULT '19:00',
  deadline_time TEXT NOT NULL DEFAULT '20:00',
  blocked_processes TEXT NOT NULL DEFAULT '["Discord.exe","Vesktop.exe","Steam.exe","EpicGamesLauncher.exe","Spotify.exe"]',
  allowed_processes TEXT NOT NULL DEFAULT '["ufpi-study-tracker.exe","Code.exe","SumatraPDF.exe","Acrobat.exe","calc.exe","Calculator.exe","obsidian.exe","typst.exe"]',
  hosts_block_enabled INTEGER NOT NULL DEFAULT 0,
  blocked_domains TEXT NOT NULL DEFAULT '["www.youtube.com","youtube.com","www.reddit.com","reddit.com","x.com","twitter.com","www.twitch.tv","twitch.tv"]'
);

INSERT OR IGNORE INTO blocker_config (
  id, enabled, dry_run, soft_warning_time, deadline_time,
  blocked_processes, allowed_processes, hosts_block_enabled, blocked_domains
) VALUES (
  1, 1, 1, '19:00', '20:00',
  '["Discord.exe","Vesktop.exe","Steam.exe","EpicGamesLauncher.exe","Spotify.exe"]',
  '["ufpi-study-tracker.exe","Code.exe","SumatraPDF.exe","Acrobat.exe","calc.exe","Calculator.exe","obsidian.exe","typst.exe"]',
  0,
  '["www.youtube.com","youtube.com","www.reddit.com","reddit.com","x.com","twitter.com","www.twitch.tv","twitch.tv"]'
);

CREATE TABLE IF NOT EXISTS blocker_bypass_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  confirmation_phrase TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lan_sync_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  bind_port INTEGER NOT NULL DEFAULT 47360,
  pairing_token TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT 'Samsung Galaxy A36',
  last_heartbeat_at TEXT NOT NULL DEFAULT '',
  last_client_ip TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO lan_sync_config (
  id, enabled, bind_port, pairing_token, device_name, last_heartbeat_at, last_client_ip
) VALUES (
  1, 0, 47360, '', 'Samsung Galaxy A36', '', ''
);

CREATE TABLE IF NOT EXISTS lan_sync_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  source_device TEXT NOT NULL DEFAULT 'Samsung Galaxy A36',
  received_at TEXT NOT NULL
);
