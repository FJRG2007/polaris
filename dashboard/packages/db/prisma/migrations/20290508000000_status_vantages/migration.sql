-- The other servers a status check is also made from, and what each said last.
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "vantageIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "vantageResults" TEXT;
