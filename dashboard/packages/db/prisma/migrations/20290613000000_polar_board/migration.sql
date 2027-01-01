-- A person's own statuses for the session board, and where they put each task.
CREATE TABLE IF NOT EXISTS "PolarBoard" (
    "userId" UUID NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarBoard_pkey" PRIMARY KEY ("userId")
);

DO $$ BEGIN
    ALTER TABLE "PolarBoard" ADD CONSTRAINT "PolarBoard_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
