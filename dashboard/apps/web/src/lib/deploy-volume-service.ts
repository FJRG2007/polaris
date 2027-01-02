/**
 * Deploy volume CRUD. A volume attaches a persistent path to a service so data
 * (e.g. a `secrets` folder of files) survives redeploys. Three kinds, all
 * confined by the daemon - never an arbitrary host path:
 *   - volume: a named docker volume.
 *   - bind:   a subpath under the host volume root (server-local).
 *   - nas:    a subpath under a storage connection's host mount, so the folder
 *             physically lives on the NAS/UNAS and can also be managed in Drive.
 * A volume lives on the same server as its application (targetId = app.targetId),
 * because a bind must resolve on the host where the container runs.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { targetLabel } from "./deploy-target-service";
import { localServerName } from "./local-server";
import { slugify } from "@polaris/deploy";
import { getDriver } from "./storage-service";
import { currentReleaseRef } from "./deploy/releases";
import { getPorts, type TargetRow } from "./deploy/runtime";
import { holdFolderToServiceRules } from "./deploy/service-rules";
import {
    canHostMount,
    isLocalNetworkHost,
    withTimeout,
    deployVolumeInputSchema,
    deployVolumeUpdateSchema,
    normalizeVolumeSource,
    UnsafePathError,
    type DeployVolumeInput,
    type DeployVolumeUpdateInput,
    type StorageProviderKind
} from "@polaris/core";

/**
 * Top-level folders under the host volume root that Polaris keeps for itself:
 * every account's coding-agent home (its sign-ins) and every database's
 * point-in-time archive. The volume root is one folder shared by everybody who
 * can deploy, so a server folder pointed at one of these would hand a service
 * somebody else's credentials or data. Never a service's to mount.
 */
const RESERVED_BIND_ROOTS = ["agent-homes", "pitr"];

/** Where Polaris keeps the server folders of Deploy's own services. */
const DEPLOY_BIND_ROOT = "polaris/deploy";

/** True when a normalized bind source falls under a folder Polaris reserves. */
export function isReservedBindSource(source: string): boolean {
    const first = source.split("/")[0] ?? "";
    return RESERVED_BIND_ROOTS.includes(first);
}

/**
 * Where one of a service's volumes is mounted from, as compose takes it. A nas
 * volume's source is confined under the mount root as `<connectionId>/<subpath>`,
 * so it resolves onto that connection's host mount; bind and named volumes pass
 * through. A server folder Polaris keeps for itself (an agent home, a database
 * archive) is refused where it is written; this stops one stored before.
 */
export function volumeMountSource(volume: {
    readonly name: string;
    readonly kind: string;
    readonly source: string | null;
    readonly connectionId: string | null;
}): { kind: "bind" | "nas" | "volume"; source: string } {
    const kind = volume.kind === "bind" ? "bind" : volume.kind === "nas" ? "nas" : "volume";
    const stored = volume.source ?? volume.name;
    if (kind === "bind" && isReservedBindSource(stored))
        throw new Error(
            `The server folder of volume ${volume.name} belongs to Polaris. Choose a different path.`
        );
    const source =
        kind === "nas" && volume.connectionId ? `${volume.connectionId}/${stored}` : stored;
    return { kind, source };
}

/** The service's SFTP server mounts its volumes; start it again on what they are now. */
async function refreshFileAccessOf(applicationId: string | null, ownerId: string): Promise<void> {
    if (!applicationId) return;
    const { refreshFileAccess } = await import("@/lib/deploy/file-access");
    await refreshFileAccess(applicationId, ownerId);
}

/**
 * Whether a service in `projectSlug` may use this normalized bind source. Refuses
 * the reserved folders, and anything in Deploy's own tree that is not this
 * project's: the tree's ancestors would mount every project's folders at once,
 * and another project's branch is that project's data.
 */
export function bindSourceAllowed(source: string, projectSlug: string): boolean {
    if (isReservedBindSource(source)) return false;
    const own = `${DEPLOY_BIND_ROOT}/${projectSlug}`;
    if (source === "polaris" || source === DEPLOY_BIND_ROOT) return false;
    if (source.startsWith(`${DEPLOY_BIND_ROOT}/`))
        return source === own || source.startsWith(`${own}/`);
    return true;
}

/** Every folder a normalized bind source sits inside, nearest last. */
function bindAncestors(source: string): string[] {
    const parts = source.split("/");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * Whether another account already has a server folder at, inside, or above this
 * source on the same host. The volume root is one folder for everybody on the
 * host and project slugs are only unique per owner, so two accounts can name the
 * same path - and the second would mount the first one's data. A null host is
 * the local one.
 */
export async function bindSourceClaimed(
    ownerId: string,
    hostId: string | null,
    source: string,
    exceptId?: string,
    claimedBefore?: Date
): Promise<boolean> {
    const clash = await prisma.volume.findFirst({
        where: {
            kind: "bind",
            target: { ownerId: { not: ownerId }, hostId },
            ...(exceptId ? { id: { not: exceptId } } : {}),
            ...(claimedBefore ? { createdAt: { lt: claimedBefore } } : {}),
            OR: [
                { source },
                { source: { startsWith: `${source}/` } },
                { source: { in: bindAncestors(source) } }
            ]
        },
        select: { id: true }
    });
    return clash !== null;
}

export interface VolumeView {
    id: string;
    name: string;
    mountPath: string;
    kind: "volume" | "bind" | "nas";
    source: string;
    connectionId: string | null;
    connectionName: string | null;
    sizeLimit: string | null;
}

/**
 * Create nas volume folder trees on one connection, so they exist and are
 * browsable in Drive. mkdir builds parents and is idempotent; a failure (NAS
 * unreachable) is swallowed - the caller must never depend on this succeeding.
 *
 * One driver serves every folder on the connection, and it is always disposed.
 * Both matter: a driver is a live session to the NAS, so opening one per folder
 * and dropping it on the floor left a socket per volume per page view, and a NAS
 * that runs out of sessions gets slower until it stops answering at all.
 *
 * Bounded, because this is a self-heal on a path the user is waiting on: a NAS
 * that has gone quiet must cost the folder check, not the screen.
 */
async function ensureNasFolders(
    connectionId: string,
    sources: readonly string[],
    ownerId: string
): Promise<void> {
    // Held separately from the timeout: giving up on waiting does not cancel the
    // connect, so the session it opens still has to be closed when it lands - or
    // the timeout leaks the very socket this function exists to not leak. Closed
    // without waiting, for the same reason: the deadline is the point.
    const opening = getDriver(connectionId, ownerId);
    try {
        const driver = await withTimeout(
            opening,
            NAS_FOLDER_TIMEOUT_MS,
            "the storage connection did not answer"
        );
        for (const source of sources) {
            await withTimeout(
                driver.mkdir(source),
                NAS_FOLDER_TIMEOUT_MS,
                "the storage connection did not answer"
            );
        }
    } catch (error) {
        console.error(`volume: could not ensure NAS folders on ${connectionId}:`, error);
    } finally {
        void opening.then((opened) => opened.dispose()).catch(() => undefined);
    }
}

/** How long the folder self-heal may hold up whatever asked for it. */
const NAS_FOLDER_TIMEOUT_MS = 10_000;

/** Group nas volumes by connection, so one session covers all of their folders. */
function nasFoldersByConnection(
    rows: readonly { kind: string; connectionId: string | null; source: string | null }[]
): Map<string, string[]> {
    const byConnection = new Map<string, string[]>();
    for (const row of rows) {
        if (row.kind !== "nas" || !row.connectionId || !row.source) continue;
        const sources = byConnection.get(row.connectionId);
        if (sources) sources.push(row.source);
        else byConnection.set(row.connectionId, [row.source]);
    }
    return byConnection;
}

/** List an application's volumes, ownership-checked. Also self-heals: makes sure
 *  every nas volume's folder exists on its connection (volumes created before the
 *  folder was auto-generated, or a folder the user removed), so Drive can browse it. */
export async function listVolumes(applicationId: string, ownerId: string): Promise<VolumeView[]> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true }
    });
    if (!app) throw new Error("Application not found");
    const rows = await prisma.volume.findMany({
        where: { applicationId },
        orderBy: { createdAt: "asc" },
        include: { connection: { select: { name: true } } }
    });
    await Promise.all(
        [...nasFoldersByConnection(rows)].map(([connectionId, sources]) =>
            ensureNasFolders(connectionId, sources, ownerId)
        )
    );
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        mountPath: row.mountPath,
        kind: row.kind === "bind" ? "bind" : row.kind === "nas" ? "nas" : "volume",
        source: row.source ?? row.name,
        connectionId: row.connectionId,
        connectionName: row.connection?.name ?? null,
        sizeLimit: row.sizeLimit
    }));
}

const shareHostSchema = z.object({ host: z.string().min(1) });

function readJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

/**
 * A service on a server out on the internet cannot keep its files on storage in
 * somebody's home or office: it would stop with that line or that power, and after a
 * restart without them it would start on an empty folder of its own disk.
 */
function refuseFarShare(server: string | null | undefined, config: string): void {
    if (!server || isLocalNetworkHost(server)) return;
    const parsed = shareHostSchema.safeParse(readJson(config));
    if (!parsed.success || !isLocalNetworkHost(parsed.data.host)) return;
    throw new Error(
        "This service runs on a server outside the network that storage is in, so it would stop whenever that network does. Keep its files on its own server, and have backups go to the storage."
    );
}

/** One path holds one thing: a volume cannot be mounted over one of the service's files. */
async function refuseFilePath(applicationId: string, mountPath: string): Promise<void> {
    const file = await prisma.envVar.findFirst({
        where: { scopeType: "file", scopeId: applicationId, key: mountPath },
        select: { id: true }
    });
    if (file) throw new Error("This service already has a file at that path. Choose another one.");
}

/** Create a volume for an application. Validates input, ownership, and (for nas)
 *  the backing storage connection, then persists a normalized, confined source. */
export async function createVolume(ownerId: string, input: DeployVolumeInput): Promise<VolumeView> {
    const result = deployVolumeInputSchema.safeParse(input);
    if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Invalid volume");
    const parsed = result.data;

    const app = await prisma.application.findFirst({
        where: { id: parsed.applicationId, environment: { project: { ownerId } } },
        select: {
            id: true,
            targetId: true,
            slug: true,
            target: { select: { hostId: true, host: { select: { address: true } } } },
            environment: { select: { project: { select: { slug: true } } } }
        }
    });
    if (!app) throw new Error("Application not found");

    // A nas volume must point at a hostd-mounted storage connection the owner
    // controls; that is the only way its bind source resolves onto the NAS.
    if (parsed.kind === "nas") {
        const connection = await prisma.storageConnection.findFirst({
            where: { id: parsed.connectionId, ownerId },
            select: { id: true, kind: true, status: true, config: true }
        });
        if (!connection) throw new Error("Storage connection not found");
        if (!canHostMount(connection.kind as StorageProviderKind))
            throw new Error(
                "This storage connection cannot be host-mounted, so it cannot back a NAS volume"
            );
        if (connection.status !== "active") throw new Error("The storage connection is not active");
        refuseFarShare(app.target.host?.address, connection.config);
    }

    // A named docker volume derives its source from the name. For bind/nas, use the
    // path the user typed or picked; when omitted, generate a structured one under
    // polaris/deploy/<project>/<app>/<name> so volumes stay organized on the NAS/host.
    const explicit = parsed.source?.trim();
    const generated = `polaris/deploy/${app.environment.project.slug}/${app.slug}/${slugify(parsed.name)}`;
    const raw = parsed.kind === "volume" ? parsed.name : explicit || generated;
    let source: string;
    try {
        source = normalizeVolumeSource(parsed.kind, raw);
    } catch (error) {
        if (error instanceof UnsafePathError) throw new Error("The volume source path is invalid");
        throw error;
    }
    if (parsed.kind === "bind" && !bindSourceAllowed(source, app.environment.project.slug))
        throw new Error(
            "That server folder belongs to Polaris or to another project. Choose a different path."
        );
    if (parsed.kind === "bind")
        await holdFolderToServiceRules(app.environment.project.slug, parsed.name, source);
    if (parsed.kind === "bind" && (await bindSourceClaimed(ownerId, app.target.hostId, source))) {
        // Another account's project shares this slug. A generated path steps
        // aside into a folder of its own; a typed one is that account's data.
        if (explicit)
            throw new Error(
                "That server folder is in use by another account. Choose a different path."
            );
        source = normalizeVolumeSource("bind", `${generated}-${app.id.slice(-8).toLowerCase()}`);
        if (await bindSourceClaimed(ownerId, app.target.hostId, source))
            throw new Error(
                "That server folder is in use by another account. Choose a different path."
            );
    }

    await refuseFilePath(parsed.applicationId, parsed.mountPath);
    const duplicate = await prisma.volume.findFirst({
        where: { applicationId: parsed.applicationId, mountPath: parsed.mountPath },
        select: { id: true }
    });
    if (duplicate) throw new Error("A volume is already mounted at that path");

    const created = await prisma.volume.create({
        data: {
            targetId: app.targetId,
            applicationId: parsed.applicationId,
            name: parsed.name,
            mountPath: parsed.mountPath,
            kind: parsed.kind,
            source,
            connectionId: parsed.kind === "nas" ? parsed.connectionId : null,
            sizeLimit: parsed.sizeLimit ?? null
        },
        include: { connection: { select: { name: true } } }
    });

    // Create the folder on the NAS now, so it exists and is browsable in Drive
    // right away - the same folder the container binds to at deploy.
    if (parsed.kind === "nas" && parsed.connectionId) {
        await ensureNasFolders(parsed.connectionId, [source], ownerId);
    }
    await refreshFileAccessOf(parsed.applicationId, ownerId);

    return {
        id: created.id,
        name: created.name,
        mountPath: created.mountPath,
        kind: parsed.kind,
        source,
        connectionId: created.connectionId,
        connectionName: created.connection?.name ?? null,
        sizeLimit: created.sizeLimit
    };
}

/** Update an existing volume (paths, size cap, and for nas the backing connection).
 *  `kind` is fixed at create. Ownership-checked via the target. Re-normalizes the
 *  source and, for nas, ensures the (possibly new) folder exists on the connection. */
export async function updateVolume(
    ownerId: string,
    input: DeployVolumeUpdateInput
): Promise<VolumeView> {
    const result = deployVolumeUpdateSchema.safeParse(input);
    if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Invalid volume");
    const patch = result.data;

    const existing = await prisma.volume.findFirst({
        where: { id: patch.id, target: { ownerId } },
        select: {
            id: true,
            name: true,
            kind: true,
            applicationId: true,
            source: true,
            connectionId: true,
            mountPath: true,
            target: { select: { hostId: true, host: { select: { address: true } } } },
            application: {
                select: { environment: { select: { project: { select: { slug: true } } } } }
            }
        }
    });
    if (!existing) throw new Error("Volume not found");
    const kind = existing.kind === "bind" ? "bind" : existing.kind === "nas" ? "nas" : "volume";

    // Resolve the backing connection (nas only), validating it can be host-mounted.
    const connectionId = kind === "nas" ? (patch.connectionId ?? existing.connectionId) : null;
    if (kind === "nas") {
        if (!connectionId) throw new Error("A storage connection is required for NAS volumes");
        const connection = await prisma.storageConnection.findFirst({
            where: { id: connectionId, ownerId },
            select: { kind: true, status: true, config: true }
        });
        if (!connection) throw new Error("Storage connection not found");
        if (!canHostMount(connection.kind as StorageProviderKind))
            throw new Error(
                "This storage connection cannot be host-mounted, so it cannot back a NAS volume"
            );
        if (connection.status !== "active") throw new Error("The storage connection is not active");
        // One already there stays editable: only choosing another is a new decision.
        if (connectionId !== existing.connectionId)
            refuseFarShare(existing.target.host?.address, connection.config);
    }

    // Re-normalize the source when the path changed (named volumes track the name).
    let source = existing.source ?? "";
    if (patch.source !== undefined || (kind === "volume" && patch.name !== undefined)) {
        const raw =
            kind === "volume"
                ? (patch.name ?? existing.source ?? "")
                : (patch.source ?? existing.source ?? "");
        try {
            source = normalizeVolumeSource(kind, raw);
        } catch (error) {
            if (error instanceof UnsafePathError)
                throw new Error("The volume source path is invalid");
            throw error;
        }
        const projectSlug = existing.application?.environment.project.slug ?? "";
        if (kind === "bind" && (!projectSlug || !bindSourceAllowed(source, projectSlug)))
            throw new Error(
                "That server folder belongs to Polaris or to another project. Choose a different path."
            );
        if (kind === "bind" && source !== existing.source)
            await holdFolderToServiceRules(projectSlug, patch.name ?? existing.name, source);
        if (
            kind === "bind" &&
            (await bindSourceClaimed(ownerId, existing.target.hostId, source, existing.id))
        )
            throw new Error(
                "That server folder is in use by another account. Choose a different path."
            );
    }

    // A moved mount path must not collide with another volume on the same service.
    if (patch.mountPath && patch.mountPath !== existing.mountPath) {
        if (existing.applicationId) await refuseFilePath(existing.applicationId, patch.mountPath);
        const clash = await prisma.volume.findFirst({
            where: {
                applicationId: existing.applicationId,
                mountPath: patch.mountPath,
                id: { not: existing.id }
            },
            select: { id: true }
        });
        if (clash) throw new Error("A volume is already mounted at that path");
    }

    const updated = await prisma.volume.update({
        where: { id: existing.id },
        data: {
            name: patch.name ?? undefined,
            mountPath: patch.mountPath ?? undefined,
            source,
            connectionId,
            // "" clears the cap; a value sets it; undefined leaves it unchanged.
            sizeLimit:
                patch.sizeLimit === undefined
                    ? undefined
                    : patch.sizeLimit === ""
                      ? null
                      : patch.sizeLimit
        },
        include: { connection: { select: { name: true } } }
    });

    if (kind === "nas" && connectionId) await ensureNasFolders(connectionId, [source], ownerId);
    await refreshFileAccessOf(existing.applicationId, ownerId);

    return {
        id: updated.id,
        name: updated.name,
        mountPath: updated.mountPath,
        kind,
        source,
        connectionId: updated.connectionId,
        connectionName: updated.connection?.name ?? null,
        sizeLimit: updated.sizeLimit
    };
}

/**
 * Delete a volume, ownership-checked via its target.
 *
 * `wipe` destroys the data as well as detaching the mount. It defaults to off:
 * removing a volume from a service and destroying what is inside it are two
 * different intentions, and only one of them is recoverable.
 */
export async function deleteVolume(
    id: string,
    ownerId: string,
    options?: { wipe?: boolean }
): Promise<void> {
    const volume = await prisma.volume.findFirst({
        where: { id, target: { ownerId } },
        select: { id: true, applicationId: true }
    });
    if (!volume) throw new Error("Volume not found");
    // Wipe before detaching: once the row is gone there is nothing left that
    // knows where the data was.
    if (options?.wipe) await wipeVolume(id, ownerId);
    await prisma.volume.delete({ where: { id } });
    await refreshFileAccessOf(volume.applicationId, ownerId);
}

// --- usage and wiping -------------------------------------------------------

/** A volume with everything the detail panel shows, including where it lives. */
export interface VolumeDetail extends VolumeView {
    applicationId: string | null;
    applicationName: string | null;
    /** The server it is stored on - Railway calls this the volume's region. */
    serverName: string;
    serverKind: string;
    /** True when the service it is attached to is currently deployed, which is
     *  what decides whether usage can be measured or the data reached at all. */
    serviceRunning: boolean;
}

export async function getVolume(id: string, ownerId: string): Promise<VolumeDetail> {
    const row = await prisma.volume.findFirst({
        where: { id, target: { ownerId } },
        include: {
            connection: { select: { name: true } },
            target: { select: { name: true, kind: true } },
            application: { select: { id: true, name: true, currentDeploymentId: true } }
        }
    });
    if (!row) throw new Error("Volume not found");
    return {
        id: row.id,
        name: row.name,
        mountPath: row.mountPath,
        kind: row.kind === "bind" ? "bind" : row.kind === "nas" ? "nas" : "volume",
        source: row.source ?? row.name,
        connectionId: row.connectionId,
        connectionName: row.connection?.name ?? null,
        sizeLimit: row.sizeLimit,
        applicationId: row.application?.id ?? null,
        applicationName: row.application?.name ?? null,
        serverName: targetLabel(row.target, await localServerName()),
        serverKind: row.target.kind,
        serviceRunning: Boolean(row.application?.currentDeploymentId)
    };
}

/**
 * The container a volume's data is reachable through, plus the ports to reach it
 * with. A volume is measured and emptied from inside the service that mounts it,
 * because that is the one place all three kinds resolve to the same path - a
 * named volume, a host bind and a NAS mount all appear at `mountPath` there.
 */
/**
 * The volume, the container it is mounted in, and the server that runs it.
 *
 * Exported because backups need exactly this and nothing else: a volume is only
 * readable through a container that has it mounted, and working that out twice
 * would be two places to get "the service is not running" wrong.
 */
export async function volumeRuntime(id: string, ownerId: string) {
    const volume = await prisma.volume.findFirst({
        where: { id, target: { ownerId } },
        include: {
            target: true,
            application: {
                include: {
                    environment: { include: { project: true } },
                    target: true,
                    volumes: { select: { id: true } }
                }
            }
        }
    });
    if (!volume) throw new Error("Volume not found");
    if (!volume.application) throw new Error("This volume is not attached to a service");
    if (!volume.application.currentDeploymentId) {
        throw new Error("The service is not running, so its volume cannot be reached");
    }
    const ref = await currentReleaseRef(volume.application);
    return { volume, container: ref.name, target: volume.target as TargetRow };
}

/**
 * How long a single measurement may take before it is reported as unmeasurable.
 * `du` walks the whole tree, and on a NAS share that has stopped answering it
 * never comes back at all - so a caller a person is waiting on gets an answer
 * either way rather than a panel that loads forever.
 */
const USAGE_TIMEOUT_MS = 15_000;

/**
 * Bytes currently used by a volume, or null when it cannot be measured right now
 * (the service is not up, the image has no `du`, or the walk ran past its
 * budget). Never throws for the ordinary "nothing running" case - a chart with
 * no data is the honest answer.
 */
export async function measureVolumeUsage(id: string, ownerId: string): Promise<number | null> {
    let runtime;
    try {
        runtime = await volumeRuntime(id, ownerId);
    } catch {
        return null;
    }
    const ports = await getPorts(runtime.target, ownerId);
    try {
        return await withTimeout(
            ports.diskUsage(runtime.container, runtime.volume.mountPath),
            USAGE_TIMEOUT_MS,
            "measuring the volume took too long"
        );
    } catch {
        return null;
    } finally {
        await ports.dispose();
    }
}

/**
 * Destroy everything inside a volume, keeping the volume itself. The mount point
 * survives so the service has somewhere to write when it comes back; only the
 * contents go.
 */
export async function wipeVolume(id: string, ownerId: string): Promise<void> {
    const runtime = await volumeRuntime(id, ownerId);
    const ports = await getPorts(runtime.target, ownerId);
    try {
        await ports.wipePath(runtime.container, runtime.volume.mountPath);
    } finally {
        await ports.dispose();
    }
    // A NAS volume is also a Drive folder, and Drive keeps its own size cache -
    // leaving it behind would report the old figure until something else evicts it.
    if (runtime.volume.kind === "nas" && runtime.volume.connectionId && runtime.volume.source) {
        await prisma.driveFolderSize
            .deleteMany({
                where: {
                    connectionId: runtime.volume.connectionId,
                    path: { startsWith: runtime.volume.source }
                }
            })
            .catch(() => undefined);
    }
}
