-- A small picture of each deployed site's front page, for its project's card.
CREATE TABLE IF NOT EXISTS "ServicePreview" (
    "applicationId" UUID NOT NULL,
    "image" BYTEA,
    "deploymentId" UUID,
    "takenAt" TIMESTAMP(3),
    "triedDeploymentId" UUID NOT NULL,
    "triedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServicePreview_pkey" PRIMARY KEY ("applicationId"),
    CONSTRAINT "ServicePreview_applicationId_fkey" FOREIGN KEY ("applicationId")
        REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
