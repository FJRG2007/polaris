-- The sign-in account a reviewer model runs on, beside the model (two accounts can list the same one).
ALTER TABLE "AgentRepo" ADD COLUMN IF NOT EXISTS "sessionReviewerAccount" TEXT;
