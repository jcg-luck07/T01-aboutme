CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys(account_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS notes_account ON notes(account_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY,
    passkey_id TEXT NOT NULL REFERENCES passkeys(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_passkey ON sessions(passkey_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS challenges (
    id TEXT PRIMARY KEY,
    challenge TEXT NOT NULL,
    browser TEXT NOT NULL,
    kind TEXT NOT NULL,
    account_id TEXT,
    account_name TEXT,
    session_digest TEXT,
    expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS challenge_expiration ON challenges(expires);
