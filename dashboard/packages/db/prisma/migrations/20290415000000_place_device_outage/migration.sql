-- AlterTable
ALTER TABLE "PlaceDevice" ADD COLUMN "offlineSince" TIMESTAMP(3),
ADD COLUMN "offlineReportedAt" TIMESTAMP(3),
ADD COLUMN "backSince" TIMESTAMP(3);
