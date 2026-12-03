-- Values entered in the first-run setup wizard (Tesla application, domain).
-- An environment variable with the same key always wins. Secret values are sealed
-- with the encryption key (AES-256-GCM) and `value` is empty for them.

CREATE TABLE installation (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    sealed BYTEA,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((sealed IS NULL) OR (value = ''))
);
