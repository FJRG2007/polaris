/**
 * Which services call which by a private name.
 *
 * Read from the variables a service's containers really get, and from the links drawn
 * between projects. A database's container name and `<name>.polaris.internal` answer on
 * one machine's networks, so wherever the two run apart each of these needs a path
 * (see `plan.ts`).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { mergedEnv } from "@/lib/deploy-service";
import { cleanPorts, mentionedPorts } from "./plan";
import * as names from "@/lib/deploy/private-names";
import { networkModeOf } from "@/lib/deploy/service-networks";
import { resolveServiceReferences } from "@/lib/deploy/references";
import { defaultDbPort, linksOfLayout, serviceName } from "@polaris/deploy";

/** A variable that holds nothing but a host. */
const HOST_KEY = /(HOST|SERVER|ADDR|ADDRESS|ENDPOINT|URL|URI|NODES?)$/i;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether any variable leads to one of these names. A bare name is an ordinary word
 *  ("web", "cache"), so it only counts where a host goes. */
export function mentions(
    env: Readonly<Record<string, string>>,
    called: { readonly full: readonly string[]; readonly bare: readonly string[] }
): boolean {
    const one = (list: readonly string[]) => list.filter(Boolean).map(escaped).join("|");
    const full = one(called.full);
    const bare = one(called.bare);
    const whole = full ? new RegExp(`(^|[^a-z0-9.-])(${full})($|[^a-z0-9-])`, "i") : null;
    const host = bare
        ? new RegExp(`(//|@)(${bare})($|[:/?,])|(^|[\\s,;=])(${bare}):\\d`, "i")
        : null;
    const alone = bare ? new RegExp(`^\\s*(${bare})\\s*$`, "i") : null;
    return Object.entries(env).some(
        ([key, value]) =>
            whole?.test(value) || host?.test(value) || (HOST_KEY.test(key) && alone?.test(value))
    );
}

const TARGET = { id: true, kind: true, hostId: true, runtime: true } as const;
const ENVIRONMENT = {
    select: {
        id: true,
        networkMode: true,
        layout: true,
        project: { select: { slug: true, ownerId: true } }
    }
} as const;
const FACTS = {
    id: true,
    name: true,
    slug: true,
    targetId: true,
    privateNetwork: true,
    target: { select: TARGET },
    environment: ENVIRONMENT
} as const;
const APP_FACTS = {
    ...FACTS,
    sourceType: true,
    sourceConfig: true,
    domains: {
        where: { enabled: true, deploymentId: null },
        select: { targetPort: true, kind: true }
    }
} as const;
const DB_FACTS = {
    ...FACTS,
    image: true,
    containerName: true,
    topology: true,
    clusterMasters: true
} as const;

export interface PathService {
    readonly kind: names.PrivateKind;
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly targetId: string;
    readonly privateNetwork: string;
    readonly environment: {
        readonly id: string;
        readonly networkMode: string;
        readonly layout: string;
        readonly project: { readonly slug: string; readonly ownerId: string };
    };
    /** The name its containers answer to on their own server. */
    readonly container: string;
    /** The port it listens on, 0 when nobody knows. */
    readonly port: number;
    /** Every port known to be its own. */
    readonly ports: readonly number[];
    /** It is several containers, or on a server whose names Polaris cannot give. */
    readonly fixed: boolean;
}

type Target = { kind: string; hostId: string | null; runtime: string };
const unnamed = (target: Target) => target.runtime === "swarm" || !names.namesOn(target);

async function appsWhere(where: object): Promise<PathService[]> {
    const rows = await prisma.application.findMany({
        where: { ...where, binnedAt: null },
        select: APP_FACTS
    });
    return rows.map((row) => {
        const port = names.containerPortOf(row);
        return {
            ...row,
            kind: "application",
            container: serviceName(row.environment.project.slug, row.slug, row.id),
            port,
            ports: cleanPorts([port, ...row.domains.map((domain) => domain.targetPort)]),
            // A compose file names its own containers, and may hold any number.
            fixed: row.sourceType === "compose" || unnamed(row.target)
        };
    });
}

/** One hosted inside another instance answers through that instance, which is here. */
async function databasesWhere(where: object): Promise<PathService[]> {
    const rows = await prisma.managedDatabase.findMany({
        where: { ...where, binnedAt: null, parentId: null, provider: "" },
        select: DB_FACTS
    });
    return rows.map((row) => {
        const port = defaultDbPort(row.image);
        return {
            ...row,
            kind: "database",
            container: row.containerName,
            port,
            ports: cleanPorts([port]),
            // The members of a cluster hand clients each other's own names.
            fixed: row.topology !== "single" || row.clusterMasters !== null || unnamed(row.target)
        };
    });
}

export async function pathService(
    kind: names.PrivateKind,
    id: string
): Promise<PathService | null> {
    const found = kind === "application" ? await appsWhere({ id }) : await databasesWhere({ id });
    return found[0] ?? null;
}

export interface ServiceCall {
    readonly caller: PathService;
    readonly called: PathService;
    readonly ports: readonly number[];
}

/** Every call between services that has one end in this environment; only those of
 *  `serviceId` when it is given. */
export async function callsOf(environmentId: string, serviceId?: string): Promise<ServiceCall[]> {
    const [apps, databases] = await Promise.all([
        appsWhere({ environmentId }),
        databasesWhere({ environmentId })
    ]);
    const services = [...apps, ...databases];
    const environment = services[0]?.environment;
    if (!environment) return [];
    const drawn =
        networkModeOf(environment.networkMode) === "links"
            ? new Set(linksOfLayout(environment.layout).map((one) => `${one.source}>${one.target}`))
            : null;

    const calls: ServiceCall[] = [];
    const envOf = async (id: string) => {
        const own = await mergedEnv(environmentId, id);
        const { ownerId } = environment.project;
        // One that would not deploy still says what it was written to reach.
        return resolveServiceReferences(own, { environmentId, applicationId: id, ownerId }).then(
            (answer) => answer.env,
            () => own
        );
    };
    for (const caller of apps) {
        const called = services.filter(
            (one) =>
                one.id !== caller.id &&
                (!serviceId || caller.id === serviceId || one.id === serviceId) &&
                (!drawn || drawn.has(`${caller.id}>${one.id}`))
        );
        if (called.length === 0) continue;
        const env = await envOf(caller.id);
        for (const one of called) {
            const full = [names.privateDomainOf(one), one.container];
            const labels = names.labelsOf(one);
            if (!mentions(env, { full, bare: [...labels, one.slug] })) continue;
            const ports = [...one.ports, ...mentionedPorts(env, [...full, ...labels, one.slug])];
            calls.push({ caller, called: one, ports: cleanPorts(ports) });
        }
    }
    return [...calls, ...(await linkedCalls(services, serviceId))];
}

/** The calls that cross from one project to another. */
async function linkedCalls(
    services: readonly PathService[],
    serviceId?: string
): Promise<ServiceCall[]> {
    const ids = serviceId ? [serviceId] : services.map((one) => one.id);
    const links = await prisma.privateLink.findMany({
        where: { OR: [{ sourceId: { in: ids } }, { targetId: { in: ids } }] },
        select: { sourceId: true, targetId: true }
    });
    const known = new Map(services.map((one) => [one.id, one]));
    const missing = links
        .flatMap((link) => [link.sourceId, link.targetId])
        .filter((id) => !known.has(id));
    if (missing.length > 0) {
        const where = { id: { in: missing } };
        const others = await Promise.all([appsWhere(where), databasesWhere(where)]);
        for (const one of others.flat()) known.set(one.id, one);
    }
    return links.flatMap((link) => {
        const caller = known.get(link.sourceId);
        const called = known.get(link.targetId);
        return caller && called ? [{ caller, called, ports: called.ports }] : [];
    });
}

/** Whether a private path can carry a call between two servers. */
export function canCarry(call: ServiceCall): boolean {
    return !call.called.fixed && !call.caller.fixed && call.ports.length > 0;
}

/**
 * The services on the same server that this one cannot be parted from.
 *
 * To move it ("path"): those it calls, or is called by, in a way no path carries. To
 * start it alone when its server is gone ("calls"): everything it calls there, which
 * is gone too.
 */
export async function neighborsOf(
    app: { readonly id: string; readonly environmentId: string },
    why: "path" | "calls" = "path"
): Promise<string[]> {
    const stuck = (await callsOf(app.environmentId, app.id)).filter(
        (call) =>
            call.caller.targetId === call.called.targetId &&
            (why === "path" ? !canCarry(call) : call.caller.id === app.id)
    );
    const others = stuck.map((call) => (call.caller.id === app.id ? call.called : call.caller));
    return [...new Set(others.map((one) => one.name))].sort();
}
