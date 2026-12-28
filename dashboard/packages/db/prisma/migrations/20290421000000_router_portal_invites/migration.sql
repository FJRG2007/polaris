-- People of this Polaris invited onto a guest network, with an optional access window.
CREATE TABLE IF NOT EXISTS "RouterPortalInvite" (
    "id" UUID NOT NULL,
    "routerId" UUID NOT NULL,
    "networkId" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "invitedById" UUID NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouterPortalInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RouterPortalInvite_routerId_networkId_userId_key" ON "RouterPortalInvite"("routerId", "networkId", "userId");
CREATE INDEX IF NOT EXISTS "RouterPortalInvite_routerId_networkId_createdAt_id_idx" ON "RouterPortalInvite"("routerId", "networkId", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "RouterPortalInvite_endsAt_idx" ON "RouterPortalInvite"("endsAt");
CREATE INDEX IF NOT EXISTS "RouterPortalInvite_revokedAt_idx" ON "RouterPortalInvite"("revokedAt");
