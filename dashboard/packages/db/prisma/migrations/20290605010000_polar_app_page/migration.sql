-- An app's optional logo, and the calls of it that got no answer.
ALTER TABLE "PolarGatewayProfile" ADD COLUMN IF NOT EXISTS "logo" TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS "PolarAppError" (
    "profileId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PolarAppError_pkey" PRIMARY KEY ("profileId","day","kind")
);

ALTER TABLE "PolarAppError" DROP CONSTRAINT IF EXISTS "PolarAppError_profileId_fkey";
ALTER TABLE "PolarAppError" ADD CONSTRAINT "PolarAppError_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PolarGatewayProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
