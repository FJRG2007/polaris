/**
 * The volumes on the machine Polaris runs on, and which of them nothing needs
 * any more.
 *
 * Volumes are usually the largest thing on the disk and the only thing on it
 * that does not come back: build cache and dangling layers are rebuilt or
 * re-pulled, a volume is somebody's database, save file or upload. That is why
 * `host-space.ts` will not touch one, and why the daemon's allowlist has no
 * `/volumes/prune` in it.
 *
 * It is also why the disk fills up. An app removed by hand, a stack recreated
 * under a new project name, a database swapped for another - each leaves a
 * volume nothing references, and the only tool the internet offers for that is
 * `docker system prune -a`, which deletes everything that is not in use AT THAT
 * MOMENT. An app that happens to be stopped is not spare, and that command
 * cannot tell the difference. Neither can `docker volume prune`.
 *
 * So Polaris does not prune. It lists, it says what it knows about each one, and
 * it removes exactly the one that was named:
 *
 *   - A volume a container references is never offered, whether that container
 *     is running or stopped. The daemon refuses it too, which is the backstop.
 *   - A volume Polaris has a record for is never offered, however long it has
 *     been sitting there: it belongs to an app, and an app can be stopped for a
 *     month.
 *   - A volume younger than a day is never offered, because a deploy in progress
 *     has volumes nothing has attached yet.
 *   - What is left is shown with its size, its age and whatever it was labeled
 *     with, and goes one at a time, from a button, into the audit trail.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { shortHash } from "@polaris/deploy";
import { HostdClient } from "@polaris/hostd-client";
import {
    appVolumeDescription,
    noteVolumes,
    volumeNotes,
    volumeVerdict,
    type SeenVolume,
    type VolumeVerdict
} from "./host-resources";
import { APP_PROJECT, baseProject } from "./compose-project";
import {
    classifyVolume,
    type VolumeKind,
    type OwnPart
} from "./volume-ownership";

export { APP_PROJECT, baseProject };

/** How new is too new to be called spare. A deploy that is still building has
 *  created its volumes and attached none of them. */
const SETTLING_MS = 24 * 60 * 60 * 1000;

/** A container holding a volume open, in the terms a row says it in. */
export interface VolumeHolder {
    readonly name: string;
    readonly running: boolean;
}

/** One volume on the machine, as a screen shows it. */
export interface HostVolume {
    readonly name: string;
    /** What it is holding, or null where the daemon did not measure it. */
    readonly bytes: number | null;
    /** Whether a container - running or not - still references it. */
    readonly inUse: boolean;
    /**
     * The containers that reference it, and whether each is up.
     *
     * "Idle" on its own was the wrong half of the answer: the question somebody
     * asks a 22 GB volume is what is filling it, and the first step of that is
     * what has it open. Empty where nothing does, or where the daemon would not
     * list containers.
     */
    readonly heldBy: VolumeHolder[];
    /** The compose project it was created under, when it says so. */
    readonly project: string | null;
    /** Whose it is: Polaris's own footprint, an app's, a managed database's, a
     *  removed app's leftover, or nobody Polaris knows. Decided once, in
     *  `volume-ownership`. */
    readonly kind: VolumeKind;
    /** For `polaris`: which part of Polaris it serves. */
    readonly part: OwnPart | null;
    /** The service of the app that holds it, when one does. */
    readonly service: string | null;
    readonly createdAt: string | null;
    /** The app Polaris knows this volume belongs to, or null when it has no
     *  record of it. Set even while that app is stopped. */
    readonly owner: string | null;
    /**
     * Where in Drive its contents are, when there is a way in.
     *
     * A volume is only readable through something that has it mounted: it is a
     * directory under the daemon's own root, which nothing else on this machine
     * is allowed into. So the way in is the app that mounts it, at the path it
     * mounts it on - the same link a service's Files panel offers, from the
     * other end. Null when nothing running holds it, which is the honest answer
     * rather than a button that opens an empty folder.
     */
    readonly browseHref: string | null;
    /** Whether it may be offered for removal: nothing references it, Polaris has
     *  no record of it, and it is old enough to have settled. */
    readonly spare: boolean;
    /** Whether it was created by an application Polaris no longer holds - left by
     *  an uninstall that predates Polaris cleaning up after itself. False where
     *  the applications could not be read. */
    readonly removedApp: boolean;
    /** What it was, from Polaris's own notes - kept after its owner is gone, so
     *  a leftover can say it was an app's data rather than a hash. */
    readonly description: string | null;
    /** The last time a running container was seen using it, ISO; null when it
     *  has not been seen in use since Polaris began keeping notes. */
    readonly lastUsedAt: string | null;
    /** When Polaris first noted it, ISO - what "unused for" counts from when it
     *  was never seen in use. */
    readonly notedSince: string | null;
    /** Whether it looks safe to delete, and why. Advice: removal still refuses
     *  anything in use or owned. */
    readonly verdict: VolumeVerdict;
    readonly reason: string;
}

interface DockerVolume {
    Name?: string;
    CreatedAt?: string;
    Labels?: Record<string, string> | null;
    UsageData?: { Size?: number; RefCount?: number } | null;
}

interface DockerContainer {
    Id?: string;
    Names?: string[];
    State?: string;
    Labels?: Record<string, string> | null;
    Mounts?: { Name?: string; Type?: string; Destination?: string }[] | null;
}

function text(value: unknown): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function bytes(value: unknown): number | null {
    // The daemon reports -1 for "not measured", which is not a size.
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

async function read(daemon: HostdClient, path: string): Promise<unknown | null> {
    const reply = await daemon.dockerRequest("GET", path).catch(() => null);
    if (!reply || reply.status !== 200) return null;
    try {
        return JSON.parse(reply.body) as unknown;
    } catch {
        return null;
    }
}

/** The volume names Polaris created for something, whatever state that thing is
 *  in. Read from its own records rather than from the daemon: a stopped app's
 *  volume looks exactly like an abandoned one to Docker. */
async function claimed(): Promise<Map<string, string>> {
    const rows = await prisma.volume.findMany({
        where: { kind: "volume", source: { not: null } },
        select: { source: true, application: { select: { name: true } } }
    });
    const names = new Map<string, string>();
    for (const row of rows) {
        if (row.source) names.set(row.source, row.application?.name ?? "an app on this machine");
    }
    return names;
}

/**
 * The applications Polaris has, keyed by the compose project each one runs
 * under.
 *
 * A deployed service's project is `polaris-<hash of its id>` (see
 * `releases.ts`), which is why a volume called `polaris-dad2fc8a_data` looks
 * anonymous on screen while Polaris knows exactly whose it is. The hash is one
 * way, so this goes the other way round: every application it holds, hashed, and
 * the answer looked up by project.
 */
async function projectOwners(): Promise<
    Map<string, { id: string; name: string; description: string }>
> {
    const apps = await prisma.application.findMany({
        select: {
            id: true,
            name: true,
            environment: { select: { name: true, project: { select: { name: true } } } }
        }
    });
    return new Map(
        apps.map((app) => [
            `polaris-${shortHash(app.id, 8)}`,
            { id: app.id, name: app.name, description: appVolumeDescription(app) }
        ])
    );
}

/** The volumes Polaris's own databases keep their data in, by volume name. */
async function databaseVolumes(): Promise<
    Map<string, { id: string; name: string; engine: string }>
> {
    const rows = await prisma.managedDatabase.findMany({
        select: { id: true, name: true, engine: true, volumeName: true }
    });
    return new Map(rows.filter((row) => row.volumeName).map((row) => [row.volumeName, row]));
}

/** Whether a compose project is an application's and that application is not
 *  among `known` (keyed by `polaris-<hash>`). Pure. */
export function leftByRemovedApp(
    project: string | null,
    known: { has(project: string): boolean }
): boolean {
    const base = baseProject(project);
    return base !== null && APP_PROJECT.test(project ?? "") && !known.has(base);
}

/** What the daemon lists, or an empty list when it will not. */
async function containers(daemon: HostdClient): Promise<DockerContainer[]> {
    const listing = await read(daemon, "/containers/json?all=1");
    return Array.isArray(listing) ? (listing as DockerContainer[]) : [];
}

/** A container's name without docker's leading slash. */
function containerName(entry: DockerContainer): string {
    return (
        text(entry.Names?.[0])?.replace(/^\//, "") ?? text(entry.Id)?.slice(0, 12) ?? "a container"
    );
}

/**
 * Every volume on the machine Polaris runs on, largest first.
 *
 * Null - never an empty list - when the daemon will not answer, so a screen can
 * tell "this machine holds no volumes" from "this machine would not say".
 *
 * Sizes come from `/system/df`, which is the only call that measures them;
 * `/volumes` is what knows when each one was created and what it was labeled
 * with. A volume missing from either is still listed, with what is known.
 */
export async function hostVolumes(
    options: { strict?: boolean } = {}
): Promise<HostVolume[] | null> {
    const daemon = new HostdClient();
    const known = <T>(lookup: () => Promise<T>, none: T): Promise<T> =>
        options.strict ? lookup() : lookup().catch(() => none);
    const [listing, df, records, owners, running, databases, notes] = await Promise.all([
        read(daemon, "/volumes"),
        read(daemon, "/system/df"),
        known(claimed, new Map()),
        known<Awaited<ReturnType<typeof projectOwners>> | null>(projectOwners, null),
        containers(daemon),
        known(databaseVolumes, new Map()),
        known(() => volumeNotes(), new Map())
    ]);
    if (!listing) return null;

    // Which containers hold each volume, and where each one mounts it. Both
    // answers come from the same listing, so a volume can say what has it open
    // and offer the way in through that same container in one pass.
    const held = new Map<string, VolumeHolder[]>();
    const mounted = new Map<string, { project: string | null; destination: string }>();
    const holderProjects = new Map<string, (string | null)[]>();
    const holderService = new Map<string, string>();
    for (const entry of running) {
        const rawProject = text(entry.Labels?.["com.docker.compose.project"]);
        const project = baseProject(rawProject);
        const service = text(entry.Labels?.["com.docker.compose.service"]);
        for (const mount of entry.Mounts ?? []) {
            const volume = text(mount?.Name);
            if (!volume) continue;
            const holders = held.get(volume) ?? [];
            holders.push({ name: containerName(entry), running: entry.State === "running" });
            held.set(volume, holders);
            holderProjects.set(volume, [...(holderProjects.get(volume) ?? []), rawProject]);
            if (service && !holderService.has(volume)) holderService.set(volume, service);
            const destination = text(mount?.Destination);
            // The first one that offers a path wins; a volume mounted twice at
            // two paths is the same files either way.
            if (destination && !mounted.has(volume)) mounted.set(volume, { project, destination });
        }
    }

    const meta = new Map<string, DockerVolume>();
    for (const entry of ((listing as { Volumes?: DockerVolume[] }).Volumes ??
        []) as DockerVolume[]) {
        const name = text(entry?.Name);
        if (name) meta.set(name, entry);
    }
    const usage = new Map<string, DockerVolume>();
    for (const entry of ((df as { Volumes?: DockerVolume[] } | null)?.Volumes ??
        []) as DockerVolume[]) {
        const name = text(entry?.Name);
        if (name) usage.set(name, entry);
    }

    const now = Date.now();
    const seen: SeenVolume[] = [];
    const volumes = [...new Set([...meta.keys(), ...usage.keys()])].map<HostVolume>((name) => {
        const entry = meta.get(name);
        const measured = usage.get(name);
        const createdAt = text(entry?.CreatedAt);
        const age = createdAt ? now - new Date(createdAt).getTime() : Number.POSITIVE_INFINITY;
        const owner = records.get(name) ?? null;
        // RefCount is absent on the plain listing, so "in use" is read from the
        // measured record and an unmeasured volume is assumed to be in use.
        // Guessing the other way would offer to delete a database.
        const refs = measured ? (measured.UsageData?.RefCount ?? 0) : 1;
        const holders = held.get(name) ?? [];
        const inUse = refs > 0 || holders.length > 0;
        const project = text(entry?.Labels?.["com.docker.compose.project"]);
        // Two ways of knowing whose it is. The record is the direct one; the
        // project is what answers for a volume created before Polaris kept
        // records, or by a stack it recreated under a new name - and it is why a
        // row called `polaris-dad2fc8a_data` can say the app's name instead of
        // "Polaris has no record of this one".
        const app = owners?.get(baseProject(project) ?? "") ?? null;
        const database = databases.get(name) ?? null;
        const removedApp =
            owners !== null && owner === null && !app && leftByRemovedApp(project, owners);
        const ownership = classifyVolume({
            name,
            project,
            declaredKey: text(entry?.Labels?.["com.docker.compose.volume"]),
            holderProjects: holderProjects.get(name) ?? [],
            appKnown: owner !== null || app !== null,
            databaseKnown: database !== null,
            leftByRemovedApp: removedApp
        });
        // Polaris's own footprint is owned by Polaris, never by nobody: it is
        // refused for removal here exactly like an app's volume is.
        const belongsTo =
            ownership.kind === "polaris"
                ? "Polaris"
                : (owner ?? app?.name ?? (database ? `the ${database.name} database` : null));
        // Noted as it is now, so that when its owner goes, what it was stays.
        const used = holders.some((holder) => holder.running);
        seen.push({
            name,
            used,
            owner: app
                ? {
                      kind: "application",
                      id: app.id,
                      description: app.description,
                      purpose: "app-data"
                  }
                : database
                  ? {
                        kind: "managedDatabase",
                        id: database.id,
                        // i18n-ignore a machine-level description, stored with the volume
                        description: `Data of the ${database.name} database (${database.engine})`,
                        purpose: "database"
                    }
                  : null
        });
        const note = notes.get(name) ?? null;
        const judged = volumeVerdict({
            inUse,
            owner: belongsTo,
            note,
            madeByPolaris: /^polaris-[0-9a-f]{8}$/.test(baseProject(project) ?? ""),
            createdAt: createdAt ? new Date(createdAt) : null,
            now: new Date(now)
        });
        const way = mounted.get(name);
        const through = way ? (owners?.get(way.project ?? "") ?? app) : null;
        return {
            name,
            bytes: bytes(measured?.UsageData?.Size),
            inUse,
            heldBy: holders,
            project,
            kind: ownership.kind,
            part: ownership.part,
            service: holderService.get(name) ?? null,
            createdAt,
            owner: belongsTo,
            browseHref:
                through && way
                    ? `/drive?c=container:${through.id}&p=${encodeURIComponent(way.destination.replace(/^\/+|\/+$/g, ""))}`
                    : null,
            spare: !inUse && belongsTo === null && Number.isFinite(age) && age > SETTLING_MS,
            removedApp: ownership.kind === "removedApp",
            description: app?.description ?? note?.description ?? null,
            lastUsedAt: used
                ? new Date(now).toISOString()
                : (note?.lastUsedAt?.toISOString() ?? null),
            notedSince: note?.firstSeenAt.toISOString() ?? null,
            verdict: judged.verdict,
            reason: judged.reason
        };
    });

    // Every look is also a note - see `host-resources`. Never at the cost of the
    // answer: a list that could not be written down is still the right list.
    await noteVolumes(seen).catch((caught: unknown) => {
        console.error("polaris: could not note the volumes on this machine:", caught);
    });

    return volumes.sort((left, right) => (right.bytes ?? 0) - (left.bytes ?? 0));
}

/** Why a volume was not removed, in the terms the screen says it in. */
export type VolumeRemoval = { ok: true } | { ok: false; reason: string };

/**
 * Remove one volume, named in full.
 *
 * Re-checked here rather than trusted from the screen: the list it was chosen
 * from is a picture of a moment, and a container may have attached the volume
 * since. The daemon refuses an attached volume as well, which is the backstop
 * for the gap between this check and the call.
 */
export async function removeHostVolume(name: string): Promise<VolumeRemoval> {
    const volumes = await hostVolumes({ strict: true }).catch((caught: unknown) => {
        console.error("polaris: could not read whose the volumes are:", caught);
        return undefined;
    });
    if (volumes === undefined) {
        return { ok: false, reason: "Polaris could not read whose it is. Nothing was removed." };
    }
    if (!volumes) return { ok: false, reason: "This machine would not say what it is holding." };
    const volume = volumes.find((entry) => entry.name === name);
    if (!volume) return { ok: false, reason: "That volume is not on this machine any more." };
    if (volume.inUse)
        return { ok: false, reason: "Something is using it now. Nothing was removed." };
    if (volume.owner)
        return { ok: false, reason: `It belongs to ${volume.owner}. Nothing was removed.` };

    const reply = await new HostdClient()
        .dockerRequest("DELETE", `/volumes/${encodeURIComponent(name)}`)
        .catch(() => null);
    if (!reply) return { ok: false, reason: "This machine would not answer. Nothing was removed." };
    if (reply.status === 204) return { ok: true };
    if (reply.status === 409)
        return { ok: false, reason: "Something is using it now. Nothing was removed." };
    if (reply.status === 404)
        return { ok: false, reason: "That volume is not on this machine any more." };
    return { ok: false, reason: "This machine refused to remove it." };
}
