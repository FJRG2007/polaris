-- Whether a release's containers were given the commit they were built from.
ALTER TABLE "Deployment" ADD COLUMN "commitVars" BOOLEAN NOT NULL DEFAULT false;
