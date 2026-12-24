-- The devices a router has seen, one row each. Additive: the old per-router
-- document in "Setting" is copied in on first read and removed once copied.
CREATE TABLE IF NOT EXISTS "RouterKnownClient" (
    "id" UUID NOT NULL,
    "routerId" UUID NOT NULL,
    "mac" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "line" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "RouterKnownClient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RouterKnownClient_routerId_mac_key" ON "RouterKnownClient"("routerId", "mac");
CREATE INDEX IF NOT EXISTS "RouterKnownClient_routerId_lastSeen_id_idx" ON "RouterKnownClient"("routerId", "lastSeen", "id");

-- The addresses a device held, with first and last time seen.
CREATE TABLE IF NOT EXISTS "RouterClientAddress" (
    "id" UUID NOT NULL,
    "routerId" UUID NOT NULL,
    "mac" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "network" TEXT NOT NULL DEFAULT '',
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RouterClientAddress_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RouterClientAddress_routerId_mac_address_key" ON "RouterClientAddress"("routerId", "mac", "address");
CREATE INDEX IF NOT EXISTS "RouterClientAddress_routerId_address_lastSeen_idx" ON "RouterClientAddress"("routerId", "address", "lastSeen");
CREATE INDEX IF NOT EXISTS "RouterClientAddress_lastSeen_idx" ON "RouterClientAddress"("lastSeen");
