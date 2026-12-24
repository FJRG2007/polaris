/**
 * Containers an agent session, a sign-in or a server run left after it ended.
 *
 * Every way a session or a sign-in ends takes its container down - Stop, a
 * failed start, the sweep of sessions that went silent, the sweep of sign-ins
 * nobody finished - but each of them swallows a teardown that fails, because
 * the person is answered either way. So a daemon that did not answer at that
 * moment left a container running for good: one stopped on 2 September was still
 * up three weeks later, holding its memory, with nothing that would ever look at
 * it again.
 *
 * This is the look. It starts from what is running rather than from what the
 * database says ended, so it also catches a container whose row is gone.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HostdClient } from "@polaris/hostd-client";
import { HostdPorts } from "@/lib/deploy/ports-hostd";
import { endContainerSession, releaseContainer } from "./session-work";
import { reservedSpareIds } from "./session-spares";

/** How long after its end a container is left alone: the teardown that ended it
 *  may still be running. A container with no row at all gets the same time from
 *  when it was made, in case its row is still being written. */
export const ENDED_GRACE_MS = 5 * 60_000;

const KINDS = [
    { prefix: "polaris-session-", kind: "session" },
    { prefix: "polaris-signin-", kind: "signin" },
    // A review or other server run. Each is its own compose project with its own
    // network, and nothing else ever takes it down: enough of them and the engine
    // has no address range left for the next run.
    { prefix: "polaris-agent-", kind: "run" }
] as const;

type Kind = (typeof KINDS)[number]["kind"];

/** One container as the daemon listed it. */
export interface ListedContainer {
    readonly name: string;
    readonly project: string | null;
    readonly createdAt: Date;
}

/** What Polaris knows about the thing a container ran for: when it ended, or
 *  null while it is still going. Absent from the map when there is no row. */
export type EndedAt = ReadonlyMap<string, Date | null>;

/**
 * The compose projects to take down: containers of one kind whose owner ended
 * long enough ago, or no longer exists at all.
 *
 * Pure, so every branch can be asserted without a daemon.
 */
export function leftoverProjects(
    listed: readonly ListedContainer[],
    prefix: string,
    ended: EndedAt,
    now: Date,
    graceMs = ENDED_GRACE_MS
): string[] {
    const projects = new Set<string>();
    for (const container of listed) {
        const project = container.project ?? container.name;
        if (!project.startsWith(prefix)) continue;
        const id = project.slice(prefix.length);
        if (!id) continue;
        if (!ended.has(id)) {
            if (now.getTime() - container.createdAt.getTime() >= graceMs)
                projects.add(project);
            continue;
        }
        const at = ended.get(id) ?? null;
        if (at && now.getTime() - at.getTime() >= graceMs) projects.add(project);
    }
    return [...projects];
}

async function listed(daemon: HostdClient, prefix: string): Promise<ListedContainer[] | null> {
    const filters = encodeURIComponent(JSON.stringify({ name: [prefix] }));
    const reply = await daemon
        .dockerRequest("GET", `/containers/json?all=1&filters=${filters}`)
        .catch(() => null);
    if (!reply || reply.status !== 200) return null;
    try {
        const entries = JSON.parse(reply.body) as {
            Names?: string[];
            Labels?: Record<string, string>;
            Created?: number;
        }[];
        return entries.map((entry) => ({
            name: (entry.Names?.[0] ?? "").replace(/^\//, ""),
            project: entry.Labels?.["com.docker.compose.project"] ?? null,
            // Seconds since the epoch; a missing one reads as just made.
            createdAt: new Date(
                typeof entry.Created === "number" ? entry.Created * 1000 : Date.now()
            )
        }));
    } catch {
        return null;
    }
}

/**
 * Remove what the compose teardown left standing. A project whose compose
 * files are gone, or a container crash-looping under a restart policy, comes
 * through `composeDown` untouched - and its error is swallowed, so the pass
 * counted it as reaped and the container ran on. The engine is asked directly,
 * by the name it listed; forced, so a running one is stopped first, and `v=0`
 * so no volume goes with it.
 */
export async function removeStragglers(
    daemon: Pick<HostdClient, "dockerRequest">,
    containers: readonly ListedContainer[],
    project: string
): Promise<number> {
    let removed = 0;
    for (const container of containers) {
        if ((container.project ?? container.name) !== project || !container.name) continue;
        const reply = await daemon
            .dockerRequest("DELETE", `/containers/${encodeURIComponent(container.name)}?force=1&v=0`)
            .catch(() => null);
        if (reply && (reply.status === 204 || reply.status === 200)) removed += 1;
    }
    return removed;
}

interface Ended {
    readonly at: Map<string, Date | null>;
    /** Sessions whose work was never looked at: one that ended through its own
     *  events rather than Stop or the sweep. Saved before their container goes. */
    readonly unsaved: Set<string>;
}

async function endedAt(kind: Kind, ids: string[]): Promise<Ended> {
    if (ids.length === 0) return { at: new Map(), unsaved: new Set() };
    if (kind === "run") {
        const rows = await prisma.agentRun.findMany({
            where: { id: { in: ids } },
            select: { id: true, finishedAt: true }
        });
        return { at: new Map(rows.map((row) => [row.id, row.finishedAt])), unsaved: new Set() };
    }
    if (kind === "session") {
        const rows = await prisma.agentSession.findMany({
            where: { id: { in: ids } },
            select: { id: true, state: true, finishedAt: true, workState: true, containerId: true }
        });
        const unsaved = new Set(
            rows.filter((row) => row.workState === null && row.containerId).map((row) => row.id)
        );
        const at = new Map(
            rows.map((row) => [
                row.id,
                // Kept on purpose: its work could not be pushed, and the
                // container is the only copy until somebody pushes or discards it.
                (row.state === "stopped" || row.state === "failed") && row.workState !== "kept"
                    ? (row.finishedAt ?? new Date(0))
                    : null
            ])
        );
        return { at, unsaved };
    }
    const rows = await prisma.agentSigninAttempt.findMany({
        where: { id: { in: ids } },
        select: { id: true, endedAt: true }
    });
    return { at: new Map(rows.map((row) => [row.id, row.endedAt])), unsaved: new Set() };
}

/** Take down every leftover container on this machine. Returns how many went. */
export async function reapLeftoverContainers(
    now = new Date(),
    { only, graceMs }: { only?: Kind; graceMs?: number } = {}
): Promise<number> {
    const daemon = new HostdClient();
    let reaped = 0;
    for (const { prefix, kind } of KINDS) {
        if (only && kind !== only) continue;
        const containers = await listed(daemon, prefix);
        // A daemon that will not say what is running is not a list of nothing.
        if (!containers || containers.length === 0) continue;
        const ids = containers
            .map((container) => (container.project ?? container.name).slice(prefix.length))
            .filter((id) => /^[0-9a-f-]{36}$/i.test(id));
        // A spare waiting for its message has no session row yet; it is the
        // spare sweep's (`session-spares`), not this one's. Not knowing which
        // are spares is not knowing which are leftovers.
        const spares = kind === "session" ? await reservedSpareIds(ids).catch(() => null) : new Set();
        if (!spares) continue;
        const ended = await endedAt(kind, ids);
        for (const project of leftoverProjects(containers, prefix, ended.at, now, graceMs)) {
            // Only an id-shaped name, so nothing else that happens to share the
            // prefix is ever taken down.
            const id = project.slice(prefix.length);
            if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
            if (spares.has(id)) continue;
            if (ended.unsaved.has(id)) {
                const outcome = await endContainerSession(id).catch((error) => {
                    console.error(`polaris: could not save the work of session ${id}:`, error);
                    return null;
                });
                if (outcome && outcome.kind !== "kept") reaped += 1;
                continue;
            }
            // A session takes its checkout with it. See `releaseContainer`.
            if (kind === "session") {
                await releaseContainer(project);
                await removeStragglers(daemon, containers, project);
                reaped += 1;
                continue;
            }
            await new HostdPorts()
                .composeDown(project)
                .then(() => (reaped += 1))
                .catch(() => undefined);
            await removeStragglers(daemon, containers, project);
        }
    }
    return reaped;
}

/**
 * The same clean-up for the containers placed on pool servers.
 *
 * The box is asked what it runs, because a container there can outlive any
 * record of it. A pool server is not: listing every server's containers on
 * every pass is a connection per server per minute, and a container is only
 * ever placed there by a session row that names the server. So the rows are
 * the list - an ended session that still names a container, past its grace,
 * with its work not kept - and `containerId` is cleared once it is taken down,
 * so each one is visited once. Bounded per pass.
 */
export async function reapPoolLeftovers(now = new Date(), batch = 50): Promise<number> {
    const rows = await prisma.agentSession.findMany({
        where: {
            place: "local",
            hostId: { not: null },
            containerId: { not: null },
            state: { in: ["stopped", "failed"] },
            finishedAt: { lt: new Date(now.getTime() - ENDED_GRACE_MS) },
            OR: [{ workState: null }, { workState: { not: "kept" } }]
        },
        select: { id: true, hostId: true, containerId: true, workState: true },
        orderBy: { finishedAt: "asc" },
        take: batch
    });
    let reaped = 0;
    for (const row of rows) {
        if (!row.containerId) continue;
        if (row.workState === null) {
            const outcome = await endContainerSession(row.id).catch(() => null);
            if (!outcome || outcome.kind === "kept") continue;
        } else {
            await releaseContainer(row.containerId, row.hostId);
        }
        await prisma.agentSession
            .update({ where: { id: row.id }, data: { containerId: null } })
            .then(() => (reaped += 1))
            .catch(() => undefined);
    }
    return reaped;
}
