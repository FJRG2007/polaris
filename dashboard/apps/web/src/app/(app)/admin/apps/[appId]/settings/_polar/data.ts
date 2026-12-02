/**
 * What Polar's administrator settings show: what its chats may reach, its
 * default routing, and for Polar Code where sessions run, how full each machine
 * is and how spares are kept. Read for an administrator only.
 */

import { prisma } from "@polaris/db";
import { readPolarPolicy } from "@/lib/polar/access";
import { instanceRouting } from "@/lib/polar/router/store";
import { fallbackDetailOn } from "@/lib/polar/router/detail-setting";
import { instanceRouteKeys } from "@/lib/polar/routing-screen";
import { ALIVE_STATES, totalCeiling } from "@/lib/agents/session-capacity";
import { readPool } from "@/lib/agents/session-placement";
import { readWarm, type WarmSettings } from "@/lib/agents/session-spares";
import { readReach, type Reach } from "@/lib/agents/pool-reach-state";

export interface PoolServerRow {
    readonly hostId: string;
    readonly name: string;
    readonly address: string;
    readonly sessions: number;
    readonly live: number;
    /** Enrolled, switched on, answering and with a container engine. A server
     *  that is not is skipped by placement until it is again. */
    readonly usable: boolean;
    /** Whether it reached Polaris when last asked; null before the first time. */
    readonly reach: Reach | null;
}

export interface PolarCodeAdmin {
    readonly box: boolean;
    readonly boxSessions: number;
    readonly boxLive: number;
    readonly servers: PoolServerRow[];
    readonly warm: WarmSettings;
}

export async function polarCodeAdmin(): Promise<PolarCodeAdmin> {
    const [pool, boxSessions, warm, reach] = await Promise.all([
        readPool(),
        totalCeiling(),
        readWarm(),
        readReach()
    ]);
    const ids = pool.servers.map((server) => server.hostId);
    const [hosts, counts] = await Promise.all([
        ids.length
            ? prisma.host.findMany({
                  where: { id: { in: ids } },
                  select: {
                      id: true,
                      name: true,
                      address: true,
                      status: true,
                      offlineSince: true,
                      dockerId: true
                  }
              })
            : Promise.resolve([]),
        prisma.agentSession.groupBy({
            by: ["hostId"],
            where: { place: "local", state: { in: [...ALIVE_STATES] } },
            _count: { _all: true }
        })
    ]);
    const live = new Map(counts.map((row) => [row.hostId, row._count._all]));
    const byId = new Map(hosts.map((host) => [host.id, host]));
    return {
        box: pool.box,
        boxSessions,
        boxLive: live.get(null) ?? 0,
        warm,
        // A server removed from Polaris drops out here, as it does from placement.
        servers: pool.servers.flatMap((server) => {
            const host = byId.get(server.hostId);
            if (!host) return [];
            return [
                {
                    hostId: host.id,
                    name: host.name,
                    address: host.address,
                    sessions: server.sessions,
                    live: live.get(host.id) ?? 0,
                    usable:
                        host.status === "active" && host.offlineSince === null && host.dockerId !== null,
                    reach: reach[host.id] ?? null
                }
            ];
        })
    };
}

/** What Polar's chats may reach and its default routing: the settings above
 *  Polar Code's. */
export async function polarChatAdmin() {
    const [policy, routing, routingKeys, fallbackDetail] = await Promise.all([
        readPolarPolicy(),
        instanceRouting(),
        instanceRouteKeys(),
        fallbackDetailOn()
    ]);
    return { options: policy, routing, routingKeys, fallbackDetail };
}
