CREATE TABLE IF NOT EXISTS ai_provider_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider_kind TEXT NOT NULL DEFAULT 'ollama',
  endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
  model TEXT NOT NULL DEFAULT 'qwen2.5:7b-instruct',
  timeout_ms INTEGER NOT NULL DEFAULT 25000,
  api_key TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1
);

INSERT OR IGNORE INTO ai_provider_config (
  id, provider_kind, endpoint_url, model, timeout_ms, api_key, enabled
) VALUES (
  1, 'ollama', 'http://127.0.0.1:11434', 'qwen2.5:7b-instruct', 25000, '', 1
);
