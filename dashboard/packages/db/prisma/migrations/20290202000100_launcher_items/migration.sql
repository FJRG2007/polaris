-- Launcher rows somebody pinned, named or bound to a key. Additive: a new
-- table, nothing existing changes.

-- CreateTable
CREATE TABLE "LauncherItem" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "href" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "alias" TEXT,
    "hotkey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LauncherItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LauncherItem_userId_favorite_position_idx" ON "LauncherItem"("userId", "favorite", "position");

-- CreateIndex
CREATE UNIQUE INDEX "LauncherItem_userId_href_key" ON "LauncherItem"("userId", "href");

-- CreateIndex
CREATE UNIQUE INDEX "LauncherItem_userId_alias_key" ON "LauncherItem"("userId", "alias");

-- AddForeignKey
ALTER TABLE "LauncherItem" ADD CONSTRAINT "LauncherItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
