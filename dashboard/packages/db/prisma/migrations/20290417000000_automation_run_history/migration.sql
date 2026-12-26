-- Run history search and filters: what started each run, and an index for each
-- filter in the order the history is read. Additive; to reverse, drop the
-- indexes and the column.
ALTER TABLE "AutomationRun" ADD COLUMN IF NOT EXISTS "triggerType" TEXT;

UPDATE "AutomationRun" AS run
SET "triggerType" = node ->> 'type'
FROM "AutomationVersion" AS version,
     jsonb_array_elements(
         CASE WHEN jsonb_typeof(version."graph" -> 'nodes') = 'array'
              THEN version."graph" -> 'nodes' ELSE '[]'::jsonb END
     ) AS node
WHERE version."id" = run."versionId"
  AND node ->> 'id' = run."triggerNodeId"
  AND run."triggerType" IS NULL;

CREATE INDEX IF NOT EXISTS "AutomationRun_queuedAt_id_idx" ON "AutomationRun"("queuedAt", "id");
CREATE INDEX IF NOT EXISTS "AutomationRun_test_queuedAt_id_idx" ON "AutomationRun"("test", "queuedAt", "id");
CREATE INDEX IF NOT EXISTS "AutomationRun_status_queuedAt_id_idx" ON "AutomationRun"("status", "queuedAt", "id");
CREATE INDEX IF NOT EXISTS "AutomationRun_triggerType_queuedAt_id_idx" ON "AutomationRun"("triggerType", "queuedAt", "id");
