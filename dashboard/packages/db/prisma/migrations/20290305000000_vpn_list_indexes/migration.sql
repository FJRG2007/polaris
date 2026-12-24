-- The VPN's tables read a page at a time, narrowed in the database
-- (apps/web/src/lib/vpn/wireguard-service.ts): one keyset index per list and
-- one per cut it offers. Additive and repeatable; reversible by dropping them.

CREATE INDEX IF NOT EXISTS "VpnNode_createdAt_id_idx" ON "VpnNode"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VpnNode_exit_createdAt_idx" ON "VpnNode"("exit", "createdAt");

CREATE INDEX IF NOT EXISTS "VpnPeer_createdAt_id_idx" ON "VpnPeer"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VpnPeer_lastHandshake_idx" ON "VpnPeer"("lastHandshake");

CREATE INDEX IF NOT EXISTS "VpnAccess_createdAt_userId_idx" ON "VpnAccess"("createdAt", "userId");
CREATE INDEX IF NOT EXISTS "VpnAccess_suspended_createdAt_idx" ON "VpnAccess"("suspended", "createdAt");
