-- A person's own arguments and variables for each coding tool.
CREATE TABLE IF NOT EXISTS "AgentLaunchOption" (
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "cli" TEXT NOT NULL,
    "args" TEXT NOT NULL DEFAULT '',
    "secretNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "encryptedValues" BYTEA NOT NULL,
    "valuesNonce" BYTEA NOT NULL,
    "valuesKeyId" TEXT NOT NULL,
    PRIMARY KEY ("userId", "cli")
);
