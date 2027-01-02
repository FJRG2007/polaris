-- An archived session whose conversation and files were deleted for good.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "contentDeletedAt" TIMESTAMP(3);
