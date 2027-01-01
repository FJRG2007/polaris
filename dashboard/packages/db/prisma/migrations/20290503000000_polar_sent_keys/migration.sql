-- Messages a phone wrote with no network, by the id each one carries, so a retry never sends one twice.
CREATE TABLE IF NOT EXISTS "PolarSentKey" (
    "userId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarSentKey_pkey" PRIMARY KEY ("userId", "key")
);
ALTER TABLE "PolarSentKey" DROP CONSTRAINT IF EXISTS "PolarSentKey_userId_fkey";
ALTER TABLE "PolarSentKey" ADD CONSTRAINT "PolarSentKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
