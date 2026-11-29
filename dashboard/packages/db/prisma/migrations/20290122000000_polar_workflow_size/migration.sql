-- Polar's subagent sizing: the size guideline a person picks (Claude Code's
-- workflowSizeGuideline) and how many subagents they may have running at once,
-- plus a heartbeat on each run so the running count holds across processes, and
-- a stop request so "Stop all" reaches a run held by another process.
--
-- Additive and rerunnable: every column is nullable and added only when it is
-- missing. A null size or ceiling is the default in code, and a run row without
-- a heartbeat is read by when it started, so existing rows need no backfill.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "workflowSize" TEXT;
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "maxConcurrentAgents" INTEGER;
ALTER TABLE "PolarSubagentRun" ADD COLUMN IF NOT EXISTS "heartbeatAt" TIMESTAMP(3);
ALTER TABLE "PolarSubagentRun" ADD COLUMN IF NOT EXISTS "stopRequestedAt" TIMESTAMP(3);
