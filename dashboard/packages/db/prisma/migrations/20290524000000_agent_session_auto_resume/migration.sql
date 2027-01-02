-- Whether a session waiting on a usage limit carries on by itself.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "autoResume" BOOLEAN NOT NULL DEFAULT true;
