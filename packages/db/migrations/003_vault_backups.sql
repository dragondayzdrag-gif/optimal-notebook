-- Таблица хранит только зашифрованные снимки ALB1 и время их загрузки.
CREATE TABLE IF NOT EXISTS vault_backups (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  data BYTEA NOT NULL CHECK (octet_length(data) BETWEEN 33 AND 358400),
  CHECK (substring(data FROM 1 FOR 4) = decode('414c4231', 'hex')),
  CHECK (id = encode(sha256(data), 'hex'))
);
