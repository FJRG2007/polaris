-- An app's optional logo, and the calls of it that got no answer.
ALTER TABLE "PolarGatewayProfile" ADD COLUMN "logo" TEXT NOT NULL DEFAULT '';

CREATE TABLE "PolarAppError" (
    "profileId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PolarAppError_pkey" PRIMARY KEY ("profileId","day","kind")
);

ALTER TABLE "PolarAppError" ADD CONSTRAINT "PolarAppError_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PolarGatewayProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
