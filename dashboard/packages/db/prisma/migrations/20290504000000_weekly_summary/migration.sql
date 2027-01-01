-- When each person was last sent the weekly summary of their services.
CREATE TABLE IF NOT EXISTS "WeeklySummary" (
    "userId" UUID NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklySummary_pkey" PRIMARY KEY ("userId")
);
