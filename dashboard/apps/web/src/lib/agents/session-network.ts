/**
 * The private network a Code session's container joins on this box. Kept apart
 * from `session-container` so the deploy side, which keeps these networks
 * wanted, does not load the container machinery to name one.
 */

import { serviceNetwork, shortHash } from "@polaris/deploy";
import { getCapabilities } from "@polaris/config";

/**
 * The private network a container session joins, so Polaris can dial its web
 * servers by name for the preview (`session-preview`) and no other session can.
 * One of the daemon's service-scoped private networks: it attaches Polaris's
 * own containers to those, and prunes one once nothing but them is on it.
 */
export function sessionNetwork(sessionId: string): string {
    return serviceNetwork(`agent-session:${sessionId}`);
}

/**
 * The network a session whose environment restricts its network is put on, and
 * the only one: the host daemon creates every `polaris-net-i...` network
 * `--internal`, with no route off the machine, and attaches only the
 * dashboard to it (for the preview) - never the edge. Its egress proxy is the
 * one way out (`environments/egress-proxy.ts`). Same shape as the other
 * private networks, so the daemon's checks on a name hold for it too.
 */
export function sealedNetwork(sessionId: string): string {
    return `polaris-net-i${shortHash(`agent-sealed:${sessionId}`, 10)}`;
}

/**
 * The networks a session's container joins where it is going.
 *
 * Only on this box, where Polaris is itself a container and reaches another
 * only over a network both are on. On a pool server the preview is dialed from
 * that server, which reaches the container on its own network already, so a
 * network per session there would only be one more left behind. And only when
 * the box's daemon makes private networks: an older one would hand compose a
 * network that does not exist.
 */
export function sessionNetworks(target: { id: string; hostId: string | null }): string[] {
    if (target.hostId || !getCapabilities().privateNetworks) return [];
    return [sessionNetwork(target.id)];
}
