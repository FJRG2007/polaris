-- Remote desktops: each person's own saved sign-in for a computer, and how a
-- session signed in. Only adds. To reverse: drop the table and the column.

CREATE TABLE IF NOT EXISTS "RemoteSavedLogin" (
    "id" UUID NOT NULL,
    "computerId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "encryptedSecret" BYTEA NOT NULL,
    "secretNonce" BYTEA NOT NULL,
    "secretKeyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "RemoteSavedLogin_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RemoteSavedLogin_computerId_userId_key" ON "RemoteSavedLogin"("computerId", "userId");
CREATE INDEX IF NOT EXISTS "RemoteSavedLogin_userId_idx" ON "RemoteSavedLogin"("userId");

ALTER TABLE "RemoteSavedLogin" DROP CONSTRAINT IF EXISTS "RemoteSavedLogin_computerId_fkey";
ALTER TABLE "RemoteSavedLogin" ADD CONSTRAINT "RemoteSavedLogin_computerId_fkey" FOREIGN KEY ("computerId") REFERENCES "RemoteComputer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RemoteSavedLogin" DROP CONSTRAINT IF EXISTS "RemoteSavedLogin_userId_fkey";
ALTER TABLE "RemoteSavedLogin" ADD CONSTRAINT "RemoteSavedLogin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "signIn" TEXT NOT NULL DEFAULT '';
