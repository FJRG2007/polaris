-- Network secrets on Code environments: a value bound to a host and a header
-- that a session's egress proxy adds to its requests, so the value never
-- enters the session's container. Descriptions in the clear, values sealed.
ALTER TABLE "AgentEnvironment" ADD COLUMN IF NOT EXISTS "networkSecrets" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "AgentEnvironment" ADD COLUMN IF NOT EXISTS "encryptedNetworkSecrets" BYTEA;
ALTER TABLE "AgentEnvironment" ADD COLUMN IF NOT EXISTS "networkSecretsNonce" BYTEA;
ALTER TABLE "AgentEnvironment" ADD COLUMN IF NOT EXISTS "networkSecretsKeyId" TEXT;
