-- The other agents of a chat with more than one: the thread's own agent leads,
-- and these answer when they are named.
ALTER TABLE "PolarThread" ADD COLUMN IF NOT EXISTS "memberAgentIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
