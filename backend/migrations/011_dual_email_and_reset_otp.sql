-- Migration 011: Dual email (college_email + personal_email), username, E.164 phone, and password reset OTP fields

ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS college_email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS personal_email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_otp_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_otp_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_otp_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_otp_target TEXT;

-- Backfill lowercase username and college_email from existing seeded/registered users
UPDATE users
SET
  username = COALESCE(username, LOWER(credential)),
  college_email = COALESCE(college_email, LOWER(email))
WHERE username IS NULL OR (college_email IS NULL AND email IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS users_username_uniq_idx
  ON users (LOWER(username)) WHERE username IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_college_email_uniq_idx
  ON users (LOWER(college_email)) WHERE college_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_personal_email_uniq_idx
  ON users (LOWER(personal_email)) WHERE personal_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uniq_idx
  ON users (phone) WHERE phone IS NOT NULL;
