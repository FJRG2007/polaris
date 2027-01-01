-- A client profile as an app: which connections and models it may use, in what
-- order, its names for models and its limits. Null keeps a profile as it was.
ALTER TABLE "PolarGatewayProfile" ADD COLUMN IF NOT EXISTS "app" JSONB;
