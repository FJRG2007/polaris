/**
 * Keeping every server Polaris manages from being taken down by one service.
 *
 * The guard that does it runs on each machine and needs nothing from here to
 * act. This is the other half: making sure it is there and current, telling it
 * which services may be restarted and which never, and telling the
 * administrators what it had to do.
 *
 * What is asked of it lives here, in the settings and on each service, and is
 * handed over again whenever the machine has something else: a server that was
 * reinstalled, or a database made since, is covered without anybody opening a
 * screen.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as remote from "./server-guard";
import { shortHash } from "@polaris/deploy";
import { formatBytes } from "@polaris/core";
import { buildStamp } from "@/lib/build-stamp";
import { inBatches } from "@/lib/chat/bounded";
import { HostdClient } from "@polaris/hostd-client";
import { getLocalServerName } from "@/lib/local-server";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { getSetting, setSetting } from "@/lib/setting-store";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { notifyOperators } from "@/lib/notifications/operators";
import { serversWithDeployments } from "@/lib/deploy/server-space";
import * as report from "./report";

/** How the guard on one machine is doing. */
export type MachineGuard =
    /** Nothing runs it: the sandboxed edition, or a daemon from before it. */
    | { readonly state: "unavailable" }
    | { readonly state: "unreachable" }
    /** On its way: not installed yet, or it has not read the machine once. */
    | { readonly state: "starting" }
    | { readonly state: "stopped" }
    | { readonly state: "running"; readonly status: report.GuardStatus };

const choiceKey = (machine: string) => `servers.overload.choice.${machine}`;
const watchKey = (machine: string) => `servers.overload.watch.${machine}`;

export async function readGuardChoice(machine: string): Promise<report.GuardChoice> {
    const raw = await getSetting(choiceKey(machine)).catch(() => null);
    if (!raw) return report.DEFAULT_CHOICE;
    try {
        const parsed = report.guardChoiceSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : report.DEFAULT_CHOICE;
    } catch {
        return report.DEFAULT_CHOICE;
    }
}

/** The services on one machine, by the project their containers run in. */
async function servicesOn(machine: string) {
    const target =
        machine === LOCAL_MACHINE ? { kind: "local" } : { kind: "host", hostId: machine };
    const [apps, databases] = await Promise.all([
        prisma.application.findMany({
            where: { target },
            select: { id: true, name: true, overloadPriority: true }
        }),
        prisma.managedDatabase.findMany({
            where: { target, parentId: null },
            select: { name: true, containerName: true }
        })
    ]);
    return {
        apps: apps.map((app) => ({ ...app, project: `polaris-${shortHash(app.id, 8)}` })),
        databases
    };
}

/**
 * The policy for one machine: what was chosen for it, and per service whether it
 * may be restarted. A database is never the one restarted: it is what the rest
 * would come back to.
 */
export async function policyFor(machine: string): Promise<report.GuardPolicy> {
    const [choice, services] = await Promise.all([readGuardChoice(machine), servicesOn(machine)]);
    const projects = (priority: string) =>
        services.apps.filter((app) => app.overloadPriority === priority).map((app) => app.project);
    return {
        ...choice,
        protect: [...projects("never"), ...services.databases.map((one) => one.containerName)],
        expendable: projects("first")
    };
}

async function readLocal(): Promise<MachineGuard> {
    const client = new HostdClient();
    let answer: { status: unknown } | null;
    try {
        answer = await client.hostGuard();
    } catch {
        return { state: "unavailable" };
    }
    if (!answer) return { state: "unavailable" };
    const status = report.parseGuardStatus(answer.status);
    return status ? { state: "running", status } : { state: "starting" };
}

export async function readGuard(machine: string, now = Date.now()): Promise<MachineGuard> {
    let guard: MachineGuard;
    if (machine === LOCAL_MACHINE) guard = await readLocal();
    else {
        const answer = await remote.readServerGuard(machine);
        guard = answer.state === "missing" ? { state: "starting" } : answer;
    }
    return guard.state === "running" && report.isStale(guard.status, now) ? { state: "stopped" } : guard;
}

async function handPolicy(machine: string, policy: report.GuardPolicy): Promise<boolean> {
    if (machine !== LOCAL_MACHINE) return remote.setServerGuardPolicy(machine, policy);
    return new HostdClient().setHostGuard(policy).catch(() => false);
}

/**
 * Keep a choice, and hand it to the machine at once. False when the machine did
 * not take it: it is kept, and the next pass hands it over.
 */
export async function setGuardChoice(machine: string, choice: report.GuardChoice): Promise<boolean> {
    await setSetting(choiceKey(machine), JSON.stringify(choice));
    return handPolicy(machine, await policyFor(machine));
}

/** What the services in these events and holds are called, by container. */
export async function serviceNames(
    machine: string
): Promise<(row: { container: string | null; project: string | null }) => string | null> {
    const { apps, databases } = await servicesOn(machine);
    return ({ container, project }) => {
        const app = apps.find(
            (one) => project === one.project || project?.startsWith(`${one.project}-`)
        );
        if (app) return app.name;
        const database = databases.find(
            (one) =>
                container === one.containerName || container?.startsWith(`${one.containerName}-`)
        );
        return database?.name ?? container;
    };
}

/** One event as a sentence in the reader's language. */
function eventSentence(
    t: NamespaceTranslator<"notices">,
    event: report.GuardEvent,
    service: string
): string {
    if (event.kind === "helpless") return t("overload.helplessBody");
    if (event.kind === "cpu-held")
        return t("overload.cpuBody", { service, used: event.used, limit: event.limit });
    if (event.kind === "query-stopped")
        return t("overload.queryBody", {
            service,
            used: formatBytes(event.used),
            who: event.detail ?? "-"
        });
    if (event.kind === "went-down")
        return t("overload.wentDownBody", { service, used: formatBytes(event.used) });
    if (revived(event)) return t("overload.revivedBody", { service });
    if (event.kind === "restarted")
        return t("overload.restartedBody", { service, used: formatBytes(event.used) });
    return t("overload.memoryBody", {
        service,
        used: formatBytes(event.used),
        limit: formatBytes(event.limit)
    });
}

const revived = (event: report.GuardEvent): boolean => event.detail === report.NOT_ANSWERING;

async function tell(
    machine: string,
    name: string | null,
    events: readonly report.GuardEvent[]
): Promise<void> {
    const nameOf = await serviceNames(machine);
    const fell = events.some((event) => event.kind === "went-down");
    const worst =
        fell || events.some(
            (event) =>
                event.kind === "helpless" || (event.kind === "restarted" && !revived(event))
        );
    await notifyOperators({
        permission: "system.manage",
        event: "server.overload",
        title: "",
        body: "",
        say: (t) => {
            const server = name ?? t("overload.thisServer");
            return {
                title: t(
                    fell
                        ? "overload.wentDownTitle"
                        : worst
                          ? "overload.criticalTitle"
                          : events.every(revived)
                            ? "overload.revivedTitle"
                            : "overload.heldTitle",
                    { server }
                ),
                body: [
                    ...new Set(
                        events.map((event) =>
                            eventSentence(t, event, nameOf(event) ?? t("overload.unknownService"))
                        )
                    )
                ].join("\n")
            };
        },
        level: worst ? "danger" : "warning",
        href: `/apps/servers/${encodeURIComponent(machine)}`,
        metadata: { machine },
        condition: `overload:${machine}`
    });
}

/** What a pass remembers about a machine. */
interface Watched {
    /** The last event told, or null before the first look. */
    readonly told: number | null;
    /** When the guard there was last installed or updated, and by which build. */
    readonly ensuredAt: number;
    readonly build: string | null;
}

const NEVER: Watched = { told: null, ensuredAt: 0, build: null };

async function readWatched(machine: string): Promise<Watched> {
    const raw = await getSetting(watchKey(machine)).catch(() => null);
    if (!raw) return NEVER;
    try {
        const kept = JSON.parse(raw) as Partial<Watched>;
        return {
            told: typeof kept.told === "number" ? kept.told : null,
            ensuredAt: typeof kept.ensuredAt === "number" ? kept.ensuredAt : 0,
            build: typeof kept.build === "string" ? kept.build : null
        };
    } catch {
        return NEVER;
    }
}

const DAY_MS = 24 * 60 * 60_000;
/** Between two attempts to bring back a guard that is not running, so a server
 *  that cannot fetch the image is not asked every minute. */
const RETRY_MS = 10 * 60_000;

/** Whether a server's guard should be installed or updated now. Pure. */
export function shouldEnsure(
    state: MachineGuard["state"],
    kept: Pick<Watched, "ensuredAt" | "build">,
    build: string | null,
    now: number
): boolean {
    if (state === "unreachable" || state === "unavailable") return false;
    const since = now - kept.ensuredAt;
    if (state !== "running") return since >= RETRY_MS;
    return kept.build !== build || since >= DAY_MS;
}

async function watchOne(
    machine: { id: string; name: () => Promise<string | null> },
    now: number
): Promise<boolean> {
    const kept = await readWatched(machine.id);
    let next = kept;
    let guard = await readGuard(machine.id, now);
    const build = buildStamp();
    if (machine.id !== LOCAL_MACHINE && shouldEnsure(guard.state, kept, build, now)) {
        const ensured = await remote.ensureServerGuard(machine.id);
        next = { ...next, ensuredAt: now, build: ensured ? build : kept.build };
        if (ensured) guard = await readGuard(machine.id, now);
    }
    if (guard.state === "running") {
        const policy = await policyFor(machine.id);
        if (!report.samePolicy(policy, guard.status.policy)) await handPolicy(machine.id, policy);
        const unread = report.unreadEvents(guard.status, kept.told, now);
        if (unread.length > 0) await tell(machine.id, await machine.name(), unread);
        next = { ...next, told: Math.max(0, ...guard.status.state.events.map((one) => one.seq)) };
    }
    if (JSON.stringify(next) !== JSON.stringify(kept))
        await setSetting(watchKey(machine.id), JSON.stringify(next));
    return guard.state === "running";
}

/** Servers asked over SSH at once, so one that hangs does not hold up the rest. */
const SERVER_LANES = 6;

/** Look at every machine. Returns how many are guarded. */
export async function watchOverload(now = Date.now()): Promise<number> {
    const servers = await serversWithDeployments().catch(() => []);
    const machines = [
        { id: LOCAL_MACHINE, name: () => getLocalServerName().catch(() => null) },
        ...servers.map((server) => ({ id: server.id, name: async () => server.name }))
    ];
    const guarded = await inBatches(machines, SERVER_LANES, (machine) =>
        watchOne(machine, now).catch((error: unknown) => {
            console.error("polaris: could not look at a server's overload guard:", error);
            return false;
        })
    );
    return guarded.filter(Boolean).length;
}
