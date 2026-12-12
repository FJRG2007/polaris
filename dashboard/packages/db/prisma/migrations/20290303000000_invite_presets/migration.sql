-- What an invitation sets up before the account or the membership exists: the
-- prefilled profile and which of its fields are locked, permissions on top of
-- the role, and the things handed over on arrival. A JSON string validated on
-- read (`parseInvitePreset`). Additive: null is an invitation exactly as before.
-- To reverse: drop the two columns.
ALTER TABLE "Invite" ADD COLUMN IF NOT EXISTS "preset" TEXT;
ALTER TABLE "OrganizationInvitation" ADD COLUMN IF NOT EXISTS "preset" TEXT;
