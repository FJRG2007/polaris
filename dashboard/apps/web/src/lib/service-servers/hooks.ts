/**
 * What the rest of Deploy asks about services that run on several servers. Kept apart
 * from `service.ts`, which reaches the deploy service that reads this.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { MISSES_OUT, readSpread } from "./plan";

/** One other server a service runs on. */
export interface OtherServer {
    readonly applicationId: string;
    readonly targetId: string;
    readonly deploymentId: string;
    /** Whether visitors may be sent there. */
    readonly healthy: boolean;
}

/** Every other server a release answers on, one on its way out included. */
export async function otherServers(): Promise<OtherServer[]> {
    const rows = await prisma.serviceServer.findMany({
        where: { deploymentId: { not: null } },
        select: {
            applicationId: true,
            targetId: true,
            deploymentId: true,
            misses: true,
            error: true,
            leavingAt: true
        }
    });
    return rows.flatMap(({ deploymentId, misses, error, leavingAt, ...row }) =>
        deploymentId
            ? [{ ...row, deploymentId, healthy: !error && !leavingAt && misses < MISSES_OUT }]
            : []
    );
}

/** The services whose own server has stopped answering for them. */
export async function silentAtHome(applicationIds: readonly string[]): Promise<Set<string>> {
    if (applicationIds.length === 0) return new Set();
    const rows = await prisma.application.findMany({
        where: { id: { in: [...applicationIds] }, spread: { not: null } },
        select: { id: true, spread: true }
    });
    return new Set(
        rows.filter((row) => readSpread(row.spread).misses >= MISSES_OUT).map((row) => row.id)
    );
}

/** An address this machine's edge answers for a service that runs somewhere else. */
interface FrontedDomain {
    readonly applicationId: string;
    readonly application: {
        readonly currentDeploymentId: string | null;
        readonly target: { readonly hostId: string | null };
    };
}

/**
 * Where this machine's edge dials each service that runs on several other servers: the
 * ones that answer and run the release now serving, since the port follows the release.
 */
export async function sharedOutBy(
    domains: readonly FrontedDomain[],
    elsewhere: readonly OtherServer[],
    localIp: string | null
): Promise<Map<string, string[]>> {
    const apps = new Map(domains.map((domain) => [domain.applicationId, domain.application]));
    const others = elsewhere.filter(
        (one) =>
            one.healthy && apps.get(one.applicationId)?.currentDeploymentId === one.deploymentId
    );
    if (others.length === 0) return new Map();
    const [silent, targets, hosts] = await Promise.all([
        silentAtHome([...new Set(others.map((one) => one.applicationId))]),
        prisma.deployTarget.findMany({
            where: { id: { in: others.map((one) => one.targetId) } },
            select: { id: true, kind: true, host: { select: { address: true } } }
        }),
        prisma.host.findMany({
            where: {
                id: { in: [...apps.values()].flatMap((app) => app.target.hostId ?? []) }
            },
            select: { id: true, address: true }
        })
    ]);
    const shared = new Map<string, string[]>();
    for (const applicationId of new Set(others.map((one) => one.applicationId))) {
        const home = silent.has(applicationId)
            ? undefined
            : hosts.find((host) => host.id === apps.get(applicationId)?.target.hostId)?.address;
        const rest = others
            .filter((one) => one.applicationId === applicationId)
            .map((one) => targets.find((target) => target.id === one.targetId))
            .map((target) => (target?.kind === "local" ? localIp : target?.host?.address));
        shared.set(
            applicationId,
            [home, ...rest].filter((address): address is string => Boolean(address))
        );
    }
    return shared;
}

/** The addresses each spread service answers on several servers, by application id. */
export async function spreadNames(): Promise<Map<string, readonly string[]>> {
    const rows = await prisma.application.findMany({
        where: { spread: { not: null } },
        select: { id: true, spread: true }
    });
    return new Map(
        rows.map((row) => [
            row.id,
            readSpread(row.spread)
                .names.filter((name) => name.how === "everywhere")
                .map((name) => name.hostname)
        ])
    );
}

/** Bring a service's other servers up to what its own runs now, without waiting. */
export async function followElsewhere(applicationId: string): Promise<void> {
    try {
        if ((await prisma.serviceServer.count({ where: { applicationId } })) > 0)
            (await import("./service")).followNow(applicationId);
    } catch (error) {
        console.error("polaris: a service's other servers were not told:", error);
    }
}

/** Take a service down wherever else it runs. Throws when one could not be reached. */
export async function downElsewhere(applicationId: string): Promise<void> {
    if ((await prisma.serviceServer.count({ where: { applicationId } })) === 0) return;
    await (await import("./service")).downEverywhereElse(applicationId);
}
