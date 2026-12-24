-- The account's own lists, read a page at a time in the order each one is
-- shown, so a deep page is one range scan within the account's rows rather than
-- a sort of all of them. Additive and rerunnable.
CREATE INDEX IF NOT EXISTS "Passkey_userId_createdAt_id_idx" ON "Passkey"("userId", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "Verification_value_createdAt_id_idx" ON "Verification"("value", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "TrustedDevice_userId_lastSeenAt_idx" ON "TrustedDevice"("userId", "lastSeenAt");
CREATE INDEX IF NOT EXISTS "BlockedDevice_userId_createdAt_id_idx" ON "BlockedDevice"("userId", "createdAt", "id");
