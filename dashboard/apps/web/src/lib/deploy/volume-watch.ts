/**
 * Keeping the NAS volumes of running services attached, and saying when they are not.
 *
 * A NAS volume is a bind onto a kernel mount of the share. Two things take it away
 * without anybody touching the service: the share's mount dies (the NAS rebooted,
 * or came back on another address), or the share is mounted again while the
 * service holds the old one - a bind resolves once, when the container starts.
 * Either way the service keeps running and every file on the volume answers "Host
 * is down", and nothing used to notice until a person did.
 *
 * So every few minutes this asks, for each service with a NAS volume:
 *
 * - whether the share is mounted and answering on that machine, mounting it again
 *   when it is not (which restarts every service bound to it, see
 *   `restartAppsOnShare`), and
 * - whether the volumes answer inside the service itself, restarting it once when
 *   they do not.
 *
 * What it cannot mend is said to the service's owner and followers, once per
 * outage, and so is its return.
 */

import { prisma } from "@polaris/db";
import { getCapabilities } from "@polaris/config";
import { withTimeout } from "@polaris/core";
import * as deployReleases from "./releases";
import { parseContainerState, type RuntimePorts } from "@polaris/deploy";
import { getPorts, type TargetRow } from "./runtime";
import { resolveMountTarget } from "@/lib/storage-service";
import { nasBinding, type NasBinding } from "./nas-binding";
import {
    notifyVolumeHealth,
    openVolumeOutage,
    type VolumeCause,
    type VolumeHealth
} from "@/lib/notifications/volume-events";
import { DeviceNotConfirmed } from "@/lib/storage-whereabouts/follow";
import {
    diagnoseShare,
    mountSourceHost,
    sharingPort,
    type ShareCause
} from "@/lib/storage/share-reach";

// Soon after boot: Docker's own restart policy may have started a service before
// its share was mounted, and until this pass it writes to the machine's own disk.
const FIRST_PASS_MS = 15_000;
const WATCH_INTERVAL_MS = 3 * 60_000;
/** A NAS that is off holds a mount call for as long as the kernel's connect
 *  retries take; the pass moves on rather than waiting it out. */
const MOUNT_WAIT_MS = 60_000;
/** Container states a held service is left in, and that a start brings back. */
const STOPPED = new Set(["exited", "created"]);

interface Watched {
    id: string;
    slug: string;
    target: TargetRow;
    ownerId: string;
    projectSlug: string;
    volumes: Array<{ name: string; mountPath: string; connectionId: string; storage: string }>;
}

/** Services told their volumes are down, with what was said, so the outage is one
 *  notice and its end is another. Seeded from the bell the first time a service
 *  is judged in this process (`recall`), so a restart does not say it again. */
const told = new Map<string, Exclude<VolumeHealth, "back" | "reconnected">>();
/** Services whose open outage has been read back from the bell in this process. */
const recalled = new Set<string>();

let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;

/** Forget what was said about a service's volumes, once something else has said
 *  they are back - a share mounted again restarts it and tells its owner so. */
export function forgetVolumeNotice(applicationId: string): void {
    told.delete(applicationId);
}

export function startVolumeWatcher(): void {
    if (timer) return;
    schedule(FIRST_PASS_MS);
}

function schedule(delayMs: number): void {
    timer = setTimeout(() => {
        void checkNasVolumes().finally(() => schedule(WATCH_INTERVAL_MS));
    }, delayMs);
    timer.unref();
}

/** One pass over every running service with a NAS volume. Shares a pass already
 *  running rather than starting a second. Never throws. */
export function checkNasVolumes(): Promise<void> {
    inFlight ??= pass()
        .catch((error) => console.error("polaris: NAS volume check failed:", error))
        .finally(() => {
            inFlight = null;
        });
    return inFlight;
}

async function pass(): Promise<void> {
    const watched = await watchedServices();
    // One connection per machine and owner: a remote machine is reached over SSH,
    // and opening it once per service would be a login per service per pass.
    const byMachine = new Map<string, Watched[]>();
    for (const app of watched) {
        const key = `${app.target.hostId ?? "local"}:${app.ownerId}`;
        byMachine.set(key, [...(byMachine.get(key) ?? []), app]);
    }
    for (const apps of byMachine.values()) {
        let ports: RuntimePorts;
        try {
            ports = await getPorts(apps[0]!.target, apps[0]!.ownerId);
        } catch (error) {
            // The machine itself is away, which its own screens already say; the
            // volumes on it are not the news.
            console.error(
                `polaris: NAS volume check could not reach ${apps[0]!.slug}'s machine:`,
                error
            );
            continue;
        }
        try {
            await checkMachine(ports, apps);
        } finally {
            await ports.dispose().catch(() => undefined);
        }
    }
    // A service that stopped, was removed or lost its NAS volumes is no longer
    // watched, and whatever was said about it is over.
    const ids = new Set(watched.map((app) => app.id));
    for (const id of told.keys()) if (!ids.has(id)) told.delete(id);
    for (const id of recalled) if (!ids.has(id)) recalled.delete(id);
}

async function watchedServices(): Promise<Watched[]> {
    const rows = await prisma.application.findMany({
        where: {
            desiredState: "running",
            currentDeploymentId: { not: null },
            volumes: { some: { kind: "nas", connectionId: { not: null } } }
        },
        select: {
            id: true,
            slug: true,
            target: true,
            environment: { select: { project: { select: { ownerId: true, slug: true } } } },
            volumes: {
                where: { kind: "nas", connectionId: { not: null } },
                select: {
                    name: true,
                    mountPath: true,
                    connectionId: true,
                    connection: { select: { name: true } }
                }
            }
        }
    });
    return rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        target: row.target as TargetRow,
        ownerId: row.environment.project.ownerId,
        projectSlug: row.environment.project.slug,
        volumes: row.volumes.map((volume) => ({
            name: volume.name,
            mountPath: volume.mountPath,
            connectionId: volume.connectionId as string,
            storage: volume.connection?.name ?? volume.name
        }))
    }));
}

async function checkMachine(ports: RuntimePorts, apps: Watched[]): Promise<void> {
    // The shares first: a service cannot have its volumes while the share under
    // them is not mounted, and mounting it again restarts everybody bound to it.
    /** Shares that did not answer, with why when that could be told. */
    const unreachable = new Map<string, ShareCause | null>();
    /** Shares whose device answers but is not the one their password belongs to,
     *  with what it calls itself. Not "unreachable": the mount already made can
     *  still be reading, and the device is right there. */
    const unconfirmed = new Map<string, string>();
    /** Shares mounted and answering on the machine this pass. */
    const mounted = new Set<string>();
    /** Services the share step restarted, each already told it was reconnected. */
    const restarted = new Set<string>();
    const shares = new Set(apps.flatMap((app) => app.volumes.map((volume) => volume.connectionId)));
    const machine =
        apps[0]!.target.kind === "local" || !apps[0]!.target.hostId ? null : apps[0]!.target.hostId;
    // An edition with no host daemon mounts nothing here, so there is no share to
    // keep attached - and every pass would otherwise read as a NAS that is away.
    if (machine === null && !getCapabilities().nativeMounts) return;
    for (const connectionId of shares) {
        let mount: Awaited<ReturnType<typeof resolveMountTarget>> = null;
        try {
            mount = await resolveMountTarget(connectionId, apps[0]!.ownerId);
            // A kind the host does not mount itself: nothing here to keep attached.
            if (!mount) continue;
            const created = await withTimeout(
                ports.ensureMount(mount),
                MOUNT_WAIT_MS,
                "the storage did not answer in time"
            );
            mounted.add(connectionId);
            if (created) {
                const { restartAppsOnShare } = await import("@/lib/deploy-service");
                for (const id of await restartAppsOnShare(connectionId, machine)) restarted.add(id);
            }
        } catch (error) {
            if (error instanceof DeviceNotConfirmed && error.refusal !== "silent") {
                unconfirmed.set(connectionId, error.label ?? error.address ?? "");
                continue;
            }
            unreachable.set(connectionId, mount ? await causeOf(mount, machine) : null);
        }
    }

    for (const app of apps) {
        const container = deployReleases.serviceRef(app.projectSlug, app.slug, app.id).name;
        const lost = app.volumes.filter((volume) => unreachable.has(volume.connectionId));
        if (lost.length > 0) {
            // Held, not left running, only when the share is really missing under
            // it: bound to an empty folder on this machine's disk, where whatever
            // it writes would never reach the share, or to a mount that does not
            // answer. A mount call that failed while the service's own mount still
            // reads (a slow pass, a database or daemon hiccup) holds nothing.
            if (isMissing(await bindingOf(ports, container, app)))
                await hold(ports, container, app);
            const causes = lost.map((volume) => unreachable.get(volume.connectionId) ?? null);
            // One cause only when every lost share agrees on it.
            const cause = causes.every((each) => each === causes[0]) ? causes[0]! : null;
            await say(app, "unreachable", lost, cause);
            continue;
        }
        const refused = app.volumes.filter((volume) => unconfirmed.has(volume.connectionId));
        if (refused.length > 0) {
            // The mount made before is still the device's: while it reads, the
            // service has its files and nothing is down. Once it does not, the
            // reason is the device that will not be signed in to, said as that,
            // and the service is held off the folder it would otherwise write to.
            const missing = isMissing(await bindingOf(ports, container, app));
            if (!missing && !STOPPED.has(await statusOf(ports, container))) await settle(app);
            else {
                if (missing) await hold(ports, container, app);
                const device = unconfirmed.get(refused[0]!.connectionId) || null;
                await say(app, "unreachable", refused, "not-confirmed", device);
            }
            continue;
        }
        // Held earlier because its share was missing, and every share is back:
        // started again from what the container is, not from what was said, and
        // not said back until it runs.
        const onShares = app.volumes.every((volume) => mounted.has(volume.connectionId));
        if (onShares && !restarted.has(app.id) && STOPPED.has(await statusOf(ports, container))) {
            try {
                await ports.container(container, "start");
            } catch (error) {
                console.error(
                    `polaris: could not start ${app.slug} after its share came back:`,
                    error
                );
            }
            if (STOPPED.has(await statusOf(ports, container))) continue;
        }
        if (await answers(ports, container, app)) {
            // Restarted onto the share a moment ago, which said so already.
            if (restarted.has(app.id)) told.delete(app.id);
            else await settle(app);
            continue;
        }
        // Restarted once already this outage without the volumes coming back: a
        // restart every pass would only cut its connections again.
        if (told.get(app.id) === "detached") continue;
        // The share is fine on the machine, so the service holds a mount that is
        // not it any more. A restart binds it again.
        try {
            await ports.container(container, "restart");
        } catch (error) {
            console.error(`polaris: could not restart ${app.slug} onto its NAS volumes:`, error);
        }
        if (await answers(ports, container, app)) {
            told.delete(app.id);
            await notifyVolumeHealth(subjectOf(app, app.volumes), "reconnected");
        } else {
            await say(app, "detached", app.volumes);
        }
    }
}

/** Stop a service whose share is not there. Never throws. */
async function hold(ports: RuntimePorts, container: string, app: Watched): Promise<void> {
    try {
        await ports.container(container, "stop");
    } catch (error) {
        console.error(`polaris: could not hold ${app.slug} while its storage is away:`, error);
    }
}

/**
 * Whether the service's NAS volumes are on the share and answer, from inside it.
 * A dead mount fails it, and so does a volume that is not on a network filesystem
 * at all - a service started while the share was not mounted writes into a folder
 * on the machine's own disk, which nothing else would ever notice. A container
 * that is stopped, or an image that cannot be asked, says nothing about the
 * volumes and is taken as fine.
 */
async function answers(ports: RuntimePorts, container: string, app: Watched): Promise<boolean> {
    return !isMissing(await bindingOf(ports, container, app));
}

function bindingOf(ports: RuntimePorts, container: string, app: Watched): Promise<NasBinding> {
    return nasBinding(
        ports,
        container,
        app.volumes.map((volume) => volume.mountPath)
    );
}

/** Not on its share: on the machine's own disk, or on a mount that died. */
function isMissing(binding: NasBinding): boolean {
    return binding === "local" || binding === "dead";
}

/** What the engine says the container is doing; "unknown" when it cannot be read.
 *  Never throws. */
async function statusOf(ports: RuntimePorts, container: string): Promise<string> {
    return parseContainerState(await ports.inspect(container).catch(() => null)).status;
}

/**
 * Why a share would not mount: its file sharing refused, or the device is not
 * there. Asked from here, so only for a share mounted on the machine Polaris runs
 * on - from another machine's network the answer here would say nothing about
 * that one's. Never throws; null is "could not tell".
 */
async function causeOf(
    mount: { kind: string; source: string },
    machine: string | null
): Promise<ShareCause | null> {
    if (machine !== null) return null;
    const host = mountSourceHost(mount.kind, mount.source);
    const port = sharingPort(mount.kind);
    if (!host || port === null) return null;
    return diagnoseShare(host, port).catch(() => null);
}

/** Say a service's volumes are down, once for as long as they stay that way. */
async function say(
    app: Watched,
    health: "unreachable" | "detached",
    volumes: Watched["volumes"],
    cause: VolumeCause | null = null,
    device: string | null = null
): Promise<void> {
    await recall(app.id);
    if (told.get(app.id) === health) return;
    told.set(app.id, health);
    await notifyVolumeHealth({ ...subjectOf(app, volumes), cause, device }, health);
}

/** Read back, once per service per process, an outage the bell still holds
 *  open: one said before a restart is not said again, and its end still is. */
async function recall(applicationId: string): Promise<void> {
    if (recalled.has(applicationId)) return;
    recalled.add(applicationId);
    if (told.has(applicationId)) return;
    const open = await openVolumeOutage(applicationId);
    if (open) told.set(applicationId, open);
}

/** The volumes answer: if they had been said to be down, say they are back. */
async function settle(app: Watched): Promise<void> {
    await recall(app.id);
    if (!told.has(app.id)) return;
    told.delete(app.id);
    await notifyVolumeHealth(subjectOf(app, app.volumes), "back");
}

function subjectOf(app: Watched, volumes: Watched["volumes"]) {
    return {
        applicationId: app.id,
        storage: [...new Set(volumes.map((volume) => volume.storage))].join(", "),
        volumes: volumes.map((volume) => volume.name)
    };
}
