-- Arcade progress: results, per game totals, achievements and the leaderboard opt-out.
CREATE TABLE IF NOT EXISTS "ArcadeMatchResult" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "game" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "opponent" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "score" INTEGER,
    "durationMs" INTEGER NOT NULL,
    "xp" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArcadeMatchResult_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ArcadeGameProgress" (
    "userId" UUID NOT NULL,
    "game" TEXT NOT NULL,
    "played" INTEGER NOT NULL DEFAULT 0,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "draws" INTEGER NOT NULL DEFAULT 0,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "bestStreak" INTEGER NOT NULL DEFAULT 0,
    "bestScore" INTEGER,
    "fastestWinMs" INTEGER,
    "xp" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ArcadeGameProgress_pkey" PRIMARY KEY ("userId", "game")
);
CREATE TABLE IF NOT EXISTS "ArcadeAchievement" (
    "userId" UUID NOT NULL,
    "achievementId" TEXT NOT NULL,
    "unlockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArcadeAchievement_pkey" PRIMARY KEY ("userId", "achievementId")
);
CREATE TABLE IF NOT EXISTS "ArcadeProfile" (
    "userId" UUID NOT NULL,
    "leaderboardHidden" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ArcadeProfile_pkey" PRIMARY KEY ("userId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ArcadeMatchResult_matchId_userId_key" ON "ArcadeMatchResult"("matchId", "userId");
CREATE INDEX IF NOT EXISTS "ArcadeMatchResult_userId_game_createdAt_idx" ON "ArcadeMatchResult"("userId", "game", "createdAt");
CREATE INDEX IF NOT EXISTS "ArcadeGameProgress_game_xp_userId_idx" ON "ArcadeGameProgress"("game", "xp" DESC, "userId");
ALTER TABLE "ArcadeMatchResult" DROP CONSTRAINT IF EXISTS "ArcadeMatchResult_userId_fkey";
ALTER TABLE "ArcadeMatchResult" ADD CONSTRAINT "ArcadeMatchResult_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArcadeGameProgress" DROP CONSTRAINT IF EXISTS "ArcadeGameProgress_userId_fkey";
ALTER TABLE "ArcadeGameProgress" ADD CONSTRAINT "ArcadeGameProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArcadeAchievement" DROP CONSTRAINT IF EXISTS "ArcadeAchievement_userId_fkey";
ALTER TABLE "ArcadeAchievement" ADD CONSTRAINT "ArcadeAchievement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArcadeProfile" DROP CONSTRAINT IF EXISTS "ArcadeProfile_userId_fkey";
ALTER TABLE "ArcadeProfile" ADD CONSTRAINT "ArcadeProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
