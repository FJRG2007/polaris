-- Device plugin profiles kept on the account, so every computer signed in to it
-- has the same ones (Polaris for desktop's Stream 100 profiles).
--
-- A new table that starts empty; nothing existing changes. Every statement is
-- written so that running it a second time is a no-op.

-- CreateTable
CREATE TABLE IF NOT EXISTS "DevicePluginProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "plugin" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "file" JSONB,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DevicePluginProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DevicePluginProfile_userId_plugin_profileId_key" ON "DevicePluginProfile"("userId", "plugin", "profileId");

-- AddForeignKey
ALTER TABLE "DevicePluginProfile" DROP CONSTRAINT IF EXISTS "DevicePluginProfile_userId_fkey";
ALTER TABLE "DevicePluginProfile" ADD CONSTRAINT "DevicePluginProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
