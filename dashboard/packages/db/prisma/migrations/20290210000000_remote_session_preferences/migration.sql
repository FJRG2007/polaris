-- Remote desktops: what each person chose to connect with, for one computer or
-- (computerId null) as their default. Only adds. To reverse: drop the table.

CREATE TABLE IF NOT EXISTS "RemoteSessionPreference" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "computerId" UUID,
    "options" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteSessionPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RemoteSessionPreference_userId_computerId_key" ON "RemoteSessionPreference"("userId", "computerId");
CREATE INDEX IF NOT EXISTS "RemoteSessionPreference_computerId_idx" ON "RemoteSessionPreference"("computerId");

ALTER TABLE "RemoteSessionPreference" DROP CONSTRAINT IF EXISTS "RemoteSessionPreference_userId_fkey";
ALTER TABLE "RemoteSessionPreference" ADD CONSTRAINT "RemoteSessionPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RemoteSessionPreference" DROP CONSTRAINT IF EXISTS "RemoteSessionPreference_computerId_fkey";
ALTER TABLE "RemoteSessionPreference" ADD CONSTRAINT "RemoteSessionPreference_computerId_fkey" FOREIGN KEY ("computerId") REFERENCES "RemoteComputer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
