-- How closed a service's container is; null leaves it as the image makes it.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "hardening" TEXT;
