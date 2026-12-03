CREATE TABLE IF NOT EXISTS attachment_uploads (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  updated_at TEXT NOT NULL,
  bytes_received INTEGER NOT NULL DEFAULT 0 CHECK (bytes_received BETWEEN 0 AND 134217728)
);
CREATE INDEX IF NOT EXISTS attachment_upload_device ON attachment_uploads(device_id, updated_at);

CREATE TABLE IF NOT EXISTS attachment_parts (
  attachment_id TEXT NOT NULL REFERENCES attachment_uploads(id) ON DELETE CASCADE,
  part_index INTEGER NOT NULL CHECK (part_index BETWEEN 0 AND 511),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  data BYTEA NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 262144),
  PRIMARY KEY (attachment_id, part_index)
);

CREATE TABLE IF NOT EXISTS attachment_manifests (
  sequence BIGSERIAL PRIMARY KEY,
  attachment_id TEXT NOT NULL UNIQUE REFERENCES attachment_uploads(id),
  manifest JSONB NOT NULL
);
