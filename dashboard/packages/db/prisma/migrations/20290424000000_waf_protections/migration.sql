-- Rate limits, sign-in limit, crawler policies, image protection and the rest, one JSON
-- object per firewall scope. Empty says nothing, which is every scope that exists today.
ALTER TABLE "WafRule" ADD COLUMN IF NOT EXISTS "protections" TEXT NOT NULL DEFAULT '{}';
