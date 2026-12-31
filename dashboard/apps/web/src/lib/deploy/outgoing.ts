/**
 * Limiting where an environment's services connect to.
 *
 * Its services sit on networks made with no route off the server
 * (`limitedNetwork`), so nothing they run opens a connection outside by itself,
 * whatever it does with its own settings. Beside them runs one small proxy per
 * server - the one a restricted Code session has - on that network and on one of
 * its own that does have a route, and it lets through the addresses the
 * environment lists. A service is pointed at it with the usual proxy variables; a
 * program that ignores them reaches the services beside it and nothing else.
 *
 * Never less than that: a server that cannot make those networks, or a service
 * whose setup has another way out, is refused rather than deployed open.
 */

import { prisma } from "@polaris/db";
import { getCapabilities } from "@polaris/config";
import { setSetting } from "@/lib/setting-store";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { outwardNetwork } from "@/lib/deploy/service-networks";
import * as proxy from "@/lib/agents/environments/egress-proxy";
import { storedExternalNetworks } from "@/lib/deploy/external-networks";
import {
    limitedNamesNetwork,
    limitedNetwork,
    shortHash,
    type ComposeSpec
} from "@polaris/deploy";
import {
    outgoingObstacle,
    outgoingPolicy,
    storedOutgoing,
    type OutgoingFacts,
    type OutgoingObstacle
} from "@/lib/deploy/outgoing-schema";

/** What the proxy runs on: Node alone, which is all its script asks for. */
const IMAGE = "node:24-alpine";

/** One row per server an environment's proxy runs on, so two deploys starting at
 *  once each record their own. */
const PREFIX = "deploy.outgoing.";
const rowKey = (environmentId: string, targetId: string) => `${PREFIX}${environmentId}.${targetId}`;

/** The proxy's compose project, which is also the name it is reached by. */
export function outgoingName(environmentId: string): string {
    return `polaris-outgoing-${shortHash(`outgoing:${environmentId}`, 10)}`;
}

/** What runs on a server for one environment. Pure, so that the services' network
 *  and the proxy's are never the same one is a test. */
export function outgoingSpec(
    environmentId: string,
    hosts: readonly string[],
    own: string | null
): ComposeSpec {
    const name = outgoingName(environmentId);
    const networks = [
        limitedNetwork(environmentId),
        limitedNamesNetwork(environmentId),
        outwardNetwork(environmentId)
    ];
    return {
        project: name,
        services: [
            {
                name,
                image: IMAGE,
                pullPolicy: "missing",
                env: proxy.egressProxyEnv(outgoingPolicy(hosts, own)),
                ports: [],
                volumes: [],
                labels: { "polaris.outgoing": environmentId },
                command: [...proxy.EGRESS_PROXY_COMMAND],
                networks,
                restart: "unless-stopped",
                cpus: 1,
                memoryMb: 256
            }
        ],
        volumes: [],
        networks
    };
}

/** The variables that point a service at the proxy. The services beside it are
 *  dialed directly by their private names. */
export function outgoingVariables(environmentId: string): Record<string, string> {
    const variables = proxy.proxyVariables(outgoingName(environmentId));
    const direct = `${variables.NO_PROXY},.polaris.internal`;
    return { ...variables, NO_PROXY: direct, no_proxy: direct };
}

const REASONS: Record<OutgoingObstacle, string> = {
    cluster: "it runs on a cluster",
    compose: "it is a Compose file, which makes networks of its own",
    port: "it publishes a port on the server",
    networks: "it joins networks of your own",
    links: "it is linked to a service in another project",
    paths: "it is reached from another server over a private path"
};

/** Said where a deploy or the switch is refused. */
export function outgoingRefusal(name: string, obstacle: OutgoingObstacle): string {
    return `${name} cannot run in an environment that limits its outgoing connections: ${REASONS[obstacle]}`;
}

export interface OutgoingBlocker {
    readonly id: string;
    readonly name: string;
    readonly obstacle: OutgoingObstacle;
}

const TARGET = { select: { runtime: true, kind: true, hostId: true } } as const;

/** Whether a service has doors of its own on the server beside its main port. */
function publishesMore(sourceConfig: string): boolean {
    const source = JSON.parse(sourceConfig) as Record<string, unknown>;
    return [source.extraPorts, source.tcpProxies].some(
        (list) => Array.isArray(list) && list.length > 0
    );
}

/** The services an environment would have to change first. */
export async function outgoingBlockers(environmentId: string): Promise<OutgoingBlocker[]> {
    const [apps, databases] = await Promise.all([
        prisma.application.findMany({
            where: { environmentId, binnedAt: null },
            select: {
                id: true,
                name: true,
                sourceType: true,
                publishPort: true,
                sourceConfig: true,
                externalNetworks: true,
                target: TARGET
            }
        }),
        prisma.managedDatabase.findMany({
            where: { environmentId, binnedAt: null, provider: "" },
            select: { id: true, name: true, exposePort: true, target: TARGET }
        })
    ]);
    const ids = [...apps, ...databases].map((one) => one.id);
    const [links, paths] = await Promise.all([
        prisma.privateLink.findMany({
            where: { OR: [{ targetId: { in: ids } }, { sourceId: { in: ids } }] },
            select: { targetId: true, sourceId: true }
        }),
        prisma.privatePath.findMany({
            where: { serviceId: { in: ids } },
            select: { serviceId: true }
        })
    ]);
    const linked = new Set(links.flatMap((link) => [link.targetId, link.sourceId]));
    const across = new Set(paths.map((path) => path.serviceId));
    const facts = (id: string, runtime: string) => ({
        runtime,
        linked: linked.has(id),
        acrossServers: across.has(id)
    });
    const services: { id: string; name: string; facts: OutgoingFacts }[] = [
        ...apps.map((app) => ({
            id: app.id,
            name: app.name,
            facts: {
                ...facts(app.id, app.target.runtime),
                sourceType: app.sourceType,
                published: app.publishPort || publishesMore(app.sourceConfig),
                otherNetworks: storedExternalNetworks(app.externalNetworks).length > 0
            }
        })),
        ...databases.map((database) => ({
            id: database.id,
            name: database.name,
            facts: {
                ...facts(database.id, database.target.runtime),
                published: database.exposePort !== null,
                otherNetworks: false
            }
        }))
    ];
    return services
        .flatMap(({ id, name, facts: one }) => {
            const obstacle = outgoingObstacle(one);
            return obstacle ? [{ id, name, obstacle }] : [];
        });
}

/** Whether a server can hold such an environment. Another server always can: the
 *  deploy script makes its networks. This one can when its daemon makes them. */
function canLimit(target: Pick<TargetRow, "kind" | "hostId">): boolean {
    return target.kind !== "local" && target.hostId !== null
        ? true
        : getCapabilities().limitedNetworks;
}

/** One start at a time per environment and server: every service of an
 *  environment deployed together asks for the same proxy. */
const starting = new Map<string, Promise<void>>();

async function start(environmentId: string, target: TargetRow, ownerId: string): Promise<void> {
    const environment = await prisma.environment.findUnique({
        where: { id: environmentId },
        select: { outgoingHosts: true }
    });
    const { appBaseUrl } = await import("@/lib/domain-service");
    const own = await appBaseUrl().catch(() => null);
    // Recorded first, so a start that fails halfway is still cleaned up.
    await setSetting(rowKey(environmentId, target.id), JSON.stringify({ ownerId, left: null }));
    const ports = await getPorts(target, ownerId);
    await ports.composeUp(
        outgoingSpec(environmentId, storedOutgoing(environment?.outgoingHosts), own)
    );
}

function startOnce(environmentId: string, target: TargetRow, ownerId: string): Promise<void> {
    const key = rowKey(environmentId, target.id);
    const running = starting.get(key);
    if (running) return running;
    const started = start(environmentId, target, ownerId).finally(() => starting.delete(key));
    starting.set(key, started);
    return started;
}

/**
 * Before a service of a limited environment is deployed: refuse one with another
 * way out. Answers the variables it runs with, or null in an environment that
 * limits nothing. Starts nothing; `startOutgoing` does, once the deploy runs.
 */
export async function holdToOutgoing(
    service: { readonly id: string; readonly name: string },
    environment: { readonly id: string; readonly networkMode: string },
    target: Pick<TargetRow, "kind" | "hostId">
): Promise<Record<string, string> | null> {
    if (environment.networkMode !== "limited") return null;
    if (!canLimit(target))
        throw new Error(
            "This server cannot limit outgoing connections until Polaris is updated from Settings"
        );
    const blocker = (await outgoingBlockers(environment.id)).find((one) => one.id === service.id);
    if (blocker) throw new Error(outgoingRefusal(service.name, blocker.obstacle));
    return outgoingVariables(environment.id);
}

/** Have the proxy of a service's environment up on a server, before the service
 *  that goes out by it. Nothing to do where the environment limits nothing. */
export async function startOutgoing(
    kind: "application" | "database",
    id: string,
    target: TargetRow,
    ownerId: string
): Promise<void> {
    const select = { environment: { select: { id: true, networkMode: true } } } as const;
    const service =
        kind === "application"
            ? await prisma.application.findUnique({ where: { id }, select })
            : await prisma.managedDatabase.findUnique({ where: { id }, select });
    if (service?.environment.networkMode === "limited")
        await startOnce(service.environment.id, target, ownerId);
}

/** Refuse the switch while something in the environment has another way out. */
export async function assertCanLimit(environmentId: string): Promise<void> {
    const blockers = await outgoingBlockers(environmentId);
    if (blockers.length > 0)
        throw new Error(
            blockers
                .slice(0, 5)
                .map((one) => outgoingRefusal(one.name, one.obstacle))
                .join(". ")
        );
    const targets = await prisma.deployTarget.findMany({
        where: {
            OR: [
                { applications: { some: { environmentId, binnedAt: null } } },
                { databases: { some: { environmentId, binnedAt: null } } }
            ]
        },
        select: { kind: true, hostId: true }
    });
    if (!targets.every(canLimit))
        throw new Error("Update Polaris from Settings first: this server cannot do it yet");
}

interface ProxyRow {
    readonly ownerId: string;
    readonly left: string | null;
}

async function rowsOf(prefix: string) {
    const rows = await prisma.setting.findMany({
        where: { key: { startsWith: prefix } },
        select: { key: true, value: true },
        take: 2000
    });
    return rows.flatMap(({ key, value }) => {
        const [environmentId, targetId] = key.slice(PREFIX.length).split(".");
        try {
            const row = JSON.parse(value) as ProxyRow;
            return environmentId && targetId ? [{ key, environmentId, targetId, ...row }] : [];
        } catch {
            return [];
        }
    });
}

const TARGET_ROW = {
    id: true,
    kind: true,
    hostId: true,
    runtime: true,
    proxyNetwork: true
} as const;

/** Put a changed list to work now, on every server the environment runs on. No
 *  service starts again: only the proxy does. Answers the servers that failed. */
export async function applyOutgoingHosts(environmentId: string): Promise<string[]> {
    const failed: string[] = [];
    for (const row of await rowsOf(`${PREFIX}${environmentId}.`)) {
        const target = await prisma.deployTarget.findUnique({
            where: { id: row.targetId },
            select: { ...TARGET_ROW, name: true }
        });
        if (!target) continue;
        // Behind one already starting, which may have read the list before.
        await starting.get(row.key)?.catch(() => undefined);
        try {
            await startOnce(environmentId, target, row.ownerId);
        } catch (caught) {
            console.error(`polaris: outgoing proxy on ${target.id} did not take its list:`, caught);
            failed.push(target.name);
        }
    }
    return failed;
}

/** Note that an environment stopped limiting itself: what still runs keeps its
 *  proxy until its next deploy. */
export async function leaveOutgoing(environmentId: string): Promise<void> {
    const left = new Date().toISOString();
    for (const row of await rowsOf(`${PREFIX}${environmentId}.`))
        await setSetting(row.key, JSON.stringify({ ownerId: row.ownerId, left }));
}

/** Whether anything on a server still runs as it was before `left`. */
async function stillUsed(environmentId: string, targetId: string, left: Date): Promise<boolean> {
    const [apps, databases] = await Promise.all([
        prisma.application.findMany({
            where: { environmentId, targetId, binnedAt: null, currentDeploymentId: { not: null } },
            select: { currentDeploymentId: true }
        }),
        prisma.managedDatabase.findMany({
            where: { environmentId, targetId, binnedAt: null, provider: "", parentId: null },
            select: { id: true }
        })
    ]);
    const old = await prisma.deployment.count({
        where: { id: { in: apps.map((app) => app.currentDeploymentId!) }, createdAt: { lt: left } }
    });
    if (old > 0) return true;
    if (databases.length === 0) return false;
    const again = await prisma.deployment.findMany({
        where: { deployableId: { in: databases.map((one) => one.id) }, createdAt: { gte: left } },
        distinct: ["deployableId"],
        select: { deployableId: true }
    });
    return again.length < databases.length;
}

/** Remove the proxies nothing goes out through any more. */
export async function settleOutgoing(): Promise<number> {
    let removed = 0;
    for (const row of await rowsOf(PREFIX)) {
        const [environment, target] = await Promise.all([
            prisma.environment.findUnique({
                where: { id: row.environmentId },
                select: { networkMode: true }
            }),
            prisma.deployTarget.findUnique({
                where: { id: row.targetId },
                select: TARGET_ROW
            })
        ]);
        if (environment?.networkMode === "limited") {
            const on = { environmentId: row.environmentId, targetId: row.targetId, binnedAt: null };
            const services = await Promise.all([
                prisma.application.count({ where: on }),
                prisma.managedDatabase.count({ where: on })
            ]);
            if (services.some((count) => count > 0)) continue;
        } else if (environment) {
            const left = row.left ? new Date(row.left) : null;
            if (!left || (await stillUsed(row.environmentId, row.targetId, left))) continue;
        }
        try {
            if (target)
                await (
                    await getPorts(target, row.ownerId)
                ).composeDown(outgoingName(row.environmentId));
            await setSetting(row.key, null);
            removed += 1;
        } catch (caught) {
            console.error(`polaris: outgoing proxy on ${row.targetId} was not removed:`, caught);
        }
    }
    return removed;
}
