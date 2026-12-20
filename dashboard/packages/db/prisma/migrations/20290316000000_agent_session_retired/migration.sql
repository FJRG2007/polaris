-- A session Polaris stopped on its own to free a slot (lib/agents/session-queue.ts
-- `makeRoom`), told apart from one a person stopped. Additive and rerunnable.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "retiredAt" TIMESTAMP(3);
