-- Whether a release's containers were given the commit they were built from.
ALTER TABLE "Deployment" ADD COLUMN IF NOT EXISTS "commitVars" BOOLEAN NOT NULL DEFAULT false;
