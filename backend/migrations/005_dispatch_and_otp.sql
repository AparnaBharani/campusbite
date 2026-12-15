-- Persist dispatch metadata and email OTP sign-in challenges.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS ready_for_pickup BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS batch_id TEXT,
  ADD COLUMN IF NOT EXISTS batch_size INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS batched_with TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS delivery_slot TEXT;

CREATE TABLE IF NOT EXISTS auth_otp_challenges (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_otp_challenges_expiry_idx ON auth_otp_challenges(expires_at);
