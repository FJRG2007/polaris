-- Additive: the creator's signature over an organisation recovery key's statement.
ALTER TABLE "ChatRecoveryKey" ADD COLUMN IF NOT EXISTS "signature" BYTEA;
