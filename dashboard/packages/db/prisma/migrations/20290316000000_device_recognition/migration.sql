-- Hardware recognition across browsers (device-sessions/device-recognition).
-- Additive and rerunnable: nullable columns, null meaning "not reported yet".
ALTER TABLE "SessionRisk" ADD COLUMN IF NOT EXISTS "recognition" JSONB;
ALTER TABLE "SessionRisk" ADD COLUMN IF NOT EXISTS "recognitionScore" INTEGER;
ALTER TABLE "SessionRisk" ADD COLUMN IF NOT EXISTS "recognizedMark" TEXT;
ALTER TABLE "RiskDevice" ADD COLUMN IF NOT EXISTS "recognition" JSONB;
