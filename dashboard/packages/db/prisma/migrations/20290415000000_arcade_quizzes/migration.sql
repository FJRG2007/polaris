-- CreateTable
CREATE TABLE "ArcadeQuiz" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "questions" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArcadeQuiz_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ArcadeQuiz_ownerId_updatedAt_idx" ON "ArcadeQuiz"("ownerId", "updatedAt");

-- AddForeignKey
ALTER TABLE "ArcadeQuiz" ADD CONSTRAINT "ArcadeQuiz_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

