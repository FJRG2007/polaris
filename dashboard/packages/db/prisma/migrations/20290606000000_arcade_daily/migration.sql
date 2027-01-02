-- Word of the day: one scored attempt per account per board, running daily
-- totals, challenges, and yesterday's XP for rank movement. Additive only.
ALTER TABLE "ArcadeGameProgress" ADD COLUMN "lastDay" TEXT;
ALTER TABLE "ArcadeGameProgress" ADD COLUMN "xpBefore" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "ArcadeMatchResult_game_createdAt_idx" ON "ArcadeMatchResult"("game", "createdAt");

CREATE TABLE "ArcadeWordAttempt" (
    "userId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "guesses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "solved" BOOLEAN NOT NULL DEFAULT false,
    "points" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ArcadeWordAttempt_pkey" PRIMARY KEY ("userId","key")
);

CREATE INDEX "ArcadeWordAttempt_key_points_durationMs_userId_idx" ON "ArcadeWordAttempt"("key", "points" DESC, "durationMs", "userId");

CREATE TABLE "ArcadeDailyStanding" (
    "userId" UUID NOT NULL,
    "game" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "played" INTEGER NOT NULL DEFAULT 0,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "bestStreak" INTEGER NOT NULL DEFAULT 0,
    "bestGuesses" INTEGER,
    "lastDay" TEXT,
    "winDay" TEXT,
    "pointsBefore" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ArcadeDailyStanding_pkey" PRIMARY KEY ("userId","game")
);

CREATE INDEX "ArcadeDailyStanding_game_points_userId_idx" ON "ArcadeDailyStanding"("game", "points" DESC, "userId");

CREATE TABLE "ArcadeChallenge" (
    "code" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "seed" TEXT NOT NULL,
    "fromUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArcadeChallenge_pkey" PRIMARY KEY ("code")
);

CREATE INDEX "ArcadeChallenge_fromUserId_createdAt_idx" ON "ArcadeChallenge"("fromUserId", "createdAt");

ALTER TABLE "ArcadeWordAttempt" ADD CONSTRAINT "ArcadeWordAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArcadeDailyStanding" ADD CONSTRAINT "ArcadeDailyStanding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArcadeChallenge" ADD CONSTRAINT "ArcadeChallenge_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
