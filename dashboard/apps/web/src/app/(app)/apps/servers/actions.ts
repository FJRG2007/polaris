"use server";

/**
 * Servers app server actions. A Host is an SSH server registered once and reused
 * by Containers (Docker over SSH) and Drive (SFTP). Hosts are owner-scoped;
 * creating one test-connects to validate credentials and pin the host key before
 * anything is stored, so a bad host fails fast with a clear message.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import * as notes from "@/lib/server-notes-service";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { ServerMetrics } from "@/lib/server-probe";
import type { CommentView } from "@/lib/comments/comments";
import type { ActivityLine } from "@/lib/activity/activity";
import { setLocalEnvironment } from "@/lib/network-service";
import { getServerMetrics } from "@/lib/server-metrics-service";
import { enrollmentRefusalText } from "./enrollment-refusal-text";
import {
    hostSpace,
    reclaimBuildCache,
    reclaimHostSpace,
    type HostSpace
} from "@/lib/deploy/host-space";
import { ImageStoreBusy } from "@/lib/deploy/image-store-lock";
import {
    removeSupersededImages,
    supersededImagesPlan,
    type SupersededPlan
} from "@/lib/deploy/superseded-images-run";
import { autoRemoveOn, setAutoRemove } from "@/lib/deploy/leftover-volumes";
import { activeMoves, type ActiveMoveView } from "@/lib/storage-moves/service";
import { hostVolumes, removeHostVolume, type HostVolume } from "@/lib/deploy/host-volumes";
import {
    removeStrayContainer,
    strayContainers,
    type StrayContainer
} from "@/lib/deploy/host-containers";
import {
    cleanLeftovers,
    hostLeftovers,
    type LeftoverCleanup,
    type Leftovers
} from "@/lib/deploy/uninstall-leftovers";
import { getLocalHostId, setLocalHostId, setLocalServerName } from "@/lib/local-server";
import {
    createHost,
    hostWithAddress,
    listHosts,
    renameHost,
    setHostEnvironment,
    setHostWildcardDomain
} from "@/lib/host-service";
import * as serverEdge from "@/lib/deploy/server-edge";
import { getOrCreateHostTarget } from "@/lib/deploy-target-service";
import { isSharedHost, setSharedHost } from "@/lib/deploy/server-space";
import { findLocalPath, adoptLocalPath, type LocalPath } from "@/lib/server-local-path";
import {
    createEnrollmentSchema,
    createHostSchema,
    removeServerSchema,
    renameServerSchema,
    subjectCommentSchema,
    setServerEnvironmentSchema
} from "@polaris/core";
import {
    cancelEnrollment,
    getEnrollmentStatus,
    openEnrollment,
    type EnrollmentStatus,
    type OpenedEnrollment
} from "@/lib/enrollment-service";
import {
    createHostGroup,
    deleteHostGroup,
    listHostGroups,
    renameHostGroup,
    setHostGroupMembers,
    type HostGroupView
} from "@/lib/host-group-service";
import {
    getServerRemovalPlan,
    removeServer,
    type RemoveServerResult,
    type ServerRemovalMode,
    type ServerRemovalPlan
} from "@/lib/server-removal-service";

const SERVERS_PATH = "/apps/servers";

type ServersKey = NamespaceKey<"servers">;

/** A reply in the reader's language. */
async function say(key: ServersKey): Promise<string> {
    return (await getTranslations("servers"))(key);
}

/** What went wrong, for the reader: a service's own sentence passes through, and
 *  anything that is not an Error reads as `fallback`. */
async function failure(caught: unknown, fallback: ServersKey): Promise<string> {
    return caught instanceof Error ? caught.message : say(fallback);
}

/** The shared schemas' own sentences, keyed by their English. */
const SCHEMA_WORDS: Record<string, ServersKey> = {
    "Choose a server": "errors.schema.chooseServer",
    "Choose where the services should move to": "errors.schema.chooseDestination",
    "Not a hostname": "errors.schema.notHostname",
    "Write something first": "errors.schema.writeSomething"
};

/** The first thing a schema refused, in the reader's words; a sentence this has
 *  no words for passes through, and `fallback` stands in when it said nothing. */
async function schemaSay(message: string | undefined, fallback: ServersKey): Promise<string> {
    if (!message) return say(fallback);
    const key = SCHEMA_WORDS[message];
    return key ? say(key) : message;
}

/** What has happened to this server. */
export async function serverHistoryAction(hostId: string): Promise<ActivityLine[]> {
    const user = await requirePermission("system.manage");
    try {
        return await notes.serverHistory(hostId, user.id);
    } catch {
        return [];
    }
}

/** What people have written down about it. */
export async function serverNotesAction(hostId: string): Promise<CommentView[]> {
    const user = await requirePermission("system.manage");
    try {
        return await notes.serverNotes(hostId, user.id);
    } catch {
        return [];
    }
}

export async function postServerNoteAction(input: {
    hostId: string;
    body: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = subjectCommentSchema.safeParse({ subjectId: input.hostId, body: input.body });
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.noteRefused") };
    try {
        await notes.postServerNote(parsed.data.subjectId, user.id, parsed.data.body);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.notePost") };
    }
}

export async function deleteServerNoteAction(input: {
    hostId: string;
    commentId: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    try {
        await notes.deleteServerNote(input.hostId, user.id, input.commentId);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.noteDelete") };
    }
}

/** Whether the reader hears about this server, and changing that. */
export async function serverFollowStateAction(hostId: string): Promise<{ following: boolean }> {
    const user = await requirePermission("system.manage");
    try {
        return { following: await notes.isFollowingServer(hostId, user.id) };
    } catch {
        return { following: false };
    }
}

export async function setServerFollowAction(input: {
    hostId: string;
    following: boolean;
}): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    try {
        await notes.setFollowingServer(input.hostId, user.id, input.following);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.change") };
    }
}

export async function createHostAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = createHostSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.invalidHost") };
    // Before the SSH test: a server already listed is named, not connected to again.
    const taken = await hostWithAddress(
        user.id,
        parsed.data.config.address,
        parsed.data.config.port
    );
    if (taken !== null)
        return { error: (await getTranslations("servers"))("errors.hostTaken", { name: taken }) };
    try {
        const created = await createHost(user.id, parsed.data);
        await recordAudit({
            actorId: user.id,
            action: "host.create",
            targetType: "host",
            targetId: created.id,
            metadata: { name: parsed.data.name, address: parsed.data.config.address }
        });
    } catch (caught) {
        return {
            error: await failure(caught, "errors.connect")
        };
    }
    revalidatePath(SERVERS_PATH);
    return {};
}

/**
 * Record where a server lives. A null `hostId` means the box Polaris runs on,
 * whose classification is global config rather than a Host row. The answer always
 * wins over detection: no probe can see a router's port forwarding from inside.
 */
export async function setServerEnvironmentAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = setServerEnvironmentSchema.safeParse(input);
    if (!parsed.success) return { error: await say("errors.invalidEnvironment") };
    const { hostId, environment } = parsed.data;
    if (hostId) {
        if (!(await setHostEnvironment(user.id, hostId, environment)))
            return { error: await say("errors.notFound") };
    } else {
        await setLocalEnvironment(environment);
    }
    await recordAudit({
        actorId: user.id,
        action: "server.environment",
        targetType: hostId ? "host" : "system",
        targetId: hostId ?? "local",
        metadata: { environment }
    });
    if (hostId) await notes.recordServerEvent(hostId, user.id, "environment", { to: environment });
    revalidatePath(SERVERS_PATH);
    return {};
}

/**
 * Whether this server could be reached across the local network instead of
 * around the world, and switching it to that address.
 *
 * Two actions rather than one because there is a decision in between: what comes
 * back is shown to somebody, who then presses the button. Doing both in one call
 * would move a server's address as a side effect of asking a question.
 */
export async function findLocalPathAction(
    hostId: unknown
): Promise<{ error?: string; path?: LocalPath }> {
    const user = await requirePermission("system.manage");
    const parsed = z.string().uuid().safeParse(hostId);
    if (!parsed.success) return { error: await say("errors.notFound") };
    try {
        return { path: await findLocalPath(parsed.data, user.id) };
    } catch {
        // The reason is for the log; what a reader can do about it is the same
        // either way, and the message would name internals.
        return { error: await say("errors.askNetwork") };
    }
}

/**
 * Find a server that has moved, and move Polaris with it. One call, no question.
 *
 * The two-step above exists because there is usually a decision in between:
 * a machine reachable at its public name still works, and taking the short way
 * round is an improvement somebody chooses. This is the other case, and it has
 * no decision in it. The recorded address answers nothing, the machine was found
 * by presenting the host key this server is already pinned to, and leaving it
 * unreachable while somebody reads a sentence about it helps nobody.
 *
 * It writes ONLY when the address on record had stopped working. A server that
 * answers where it is stays where it is - this is a repair, not a preference.
 */
export async function recoverServerAddressAction(
    hostId: unknown
): Promise<{ error?: string; found?: string; path?: LocalPath }> {
    const user = await requirePermission("system.manage");
    const parsed = z.string().uuid().safeParse(hostId);
    if (!parsed.success) return { error: await say("errors.notFound") };

    let path: LocalPath;
    try {
        path = await findLocalPath(parsed.data, user.id);
    } catch {
        return { error: await say("errors.lookNetwork") };
    }
    if (path.kind !== "found" || !path.moved) return { path };

    // Verified a second time inside, against the same pinned key.
    const result = await adoptLocalPath(parsed.data, user.id, path.address);
    if (result.error) return { error: result.error, path };
    await recordAudit({
        actorId: user.id,
        action: "server.address.recovered",
        targetType: "host",
        targetId: parsed.data,
        metadata: { address: path.address }
    });
    revalidatePath("/drive");
    revalidatePath(`/apps/servers/${parsed.data}`);
    return { found: path.address, path };
}

export async function adoptLocalPathAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = z
        .object({ hostId: z.string().uuid(), address: z.string().trim().min(1).max(253) })
        .safeParse(input);
    if (!parsed.success) return { error: await say("errors.notFound") };

    const result = await adoptLocalPath(parsed.data.hostId, user.id, parsed.data.address);
    if (result.error) return result;
    await recordAudit({
        actorId: user.id,
        action: "server.address.local",
        targetType: "host",
        targetId: parsed.data.hostId,
        metadata: { address: parsed.data.address }
    });
    await notes.recordServerEvent(parsed.data.hostId, user.id, "address", {
        to: parsed.data.address
    });
    revalidatePath(SERVERS_PATH);
    return {};
}

/**
 * Rename a server. A null `hostId` means the box Polaris runs on: it has no Host
 * row, so its name is a setting, and clearing it puts the machine's own name back
 * rather than leaving a server with no label.
 */
export async function renameServerAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = renameServerSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.invalidName") };
    const { hostId, name } = parsed.data;
    if (hostId) {
        if (!name) return { error: await say("errors.nameIt") };
        const outcome = await renameHost(user.id, hostId, name);
        if (outcome === "missing") return { error: await say("errors.notFound") };
        if (outcome === "taken") return { error: await say("errors.nameTaken") };
    } else {
        await setLocalServerName(name);
    }
    await recordAudit({
        actorId: user.id,
        action: "server.rename",
        targetType: hostId ? "host" : "system",
        targetId: hostId ?? "local",
        metadata: { name }
    });
    if (hostId) await notes.recordServerEvent(hostId, user.id, "renamed", { to: name });
    revalidatePath(SERVERS_PATH);
    return {};
}

const serverWildcardSchema = z.object({
    hostId: z.string().uuid(),
    /** Blank clears it, so the server falls back to IP-derived free subdomains. */
    wildcardDomain: z.string().max(253)
});

/**
 * Point a wildcard domain at one server. Services deployed there then get a real
 * domain from that server's own edge instead of a hostname built from its IP - the
 * per-server equivalent of the Polaris host's zone layout, and the only thing that
 * gives a server reached by hostname any subdomain at all.
 */
export async function setServerWildcardAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = serverWildcardSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.invalidDomain") };
    try {
        if (
            !(await setHostWildcardDomain(user.id, parsed.data.hostId, parsed.data.wildcardDomain))
        ) {
            return { error: await say("errors.notFound") };
        }
    } catch (caught) {
        return { error: await failure(caught, "errors.saveDomain") };
    }
    await recordAudit({
        actorId: user.id,
        action: "server.wildcard",
        targetType: "host",
        targetId: parsed.data.hostId
    });
    revalidatePath(SERVERS_PATH);
    return {};
}

/**
 * Open a quick enrollment and hand back the command to run on the machine. The
 * command carries a token that is live for minutes, so it is generated when the
 * operator asks for it rather than kept on the page.
 */
export async function openEnrollmentAction(
    input: unknown
): Promise<{ enrollment?: OpenedEnrollment; error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = createEnrollmentSchema.safeParse(input);
    if (!parsed.success)
        return {
            error: await schemaSay(parsed.error.issues[0]?.message, "errors.invalidEnrollment")
        };
    try {
        return { enrollment: await openEnrollment(user.id, parsed.data) };
    } catch (caught) {
        return {
            error: await failure(caught, "errors.startEnrollment")
        };
    }
}

/** Polled by the dialog while it waits for the machine to call home. */
export async function enrollmentStatusAction(id: string): Promise<EnrollmentStatus | null> {
    const user = await requirePermission("system.manage");
    const status = await getEnrollmentStatus(id, user.id);
    // A finished enrollment added a row the list does not know about yet.
    if (status?.state === "claimed") revalidatePath(SERVERS_PATH);
    if (!status?.error) return status;
    return {
        ...status,
        error: enrollmentRefusalText(await getTranslations("servers"), status.error)
    };
}

/** Kill a command that was generated and should not be used after all. */
export async function cancelEnrollmentAction(id: string): Promise<void> {
    const user = await requirePermission("system.manage");
    await cancelEnrollment(id, user.id);
}

/**
 * What a server is running and what is eating it, for the panel behind a row.
 *
 * A machine that is off, unreachable or slow is an ordinary outcome here, not an
 * error worth throwing: the panel says it could not read the server and everything
 * else on screen stays usable.
 */
export async function serverMetricsAction(hostId: string): Promise<ServerMetrics | null> {
    const user = await requirePermission("system.manage");
    try {
        return await getServerMetrics(hostId, user.id);
    } catch {
        return null;
    }
}

/** What removing this server would take with it, for the confirmation dialog. */
export async function serverRemovalPlanAction(hostId: string): Promise<ServerRemovalPlan | null> {
    const user = await requirePermission("system.manage");
    return getServerRemovalPlan(user.id, hostId);
}

/**
 * Remove a server the way the operator chose. Moving services can take minutes -
 * it is a real deploy per service, waited on - so this is one long action rather
 * than a fire-and-forget: the dialog stays open on it and reports what happened.
 */
export async function removeServerAction(
    hostId: string,
    input: { mode: ServerRemovalMode; destinationId?: string }
): Promise<RemoveServerResult> {
    const user = await requirePermission("system.manage");
    const parsed = removeServerSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.invalidRemoval") };

    const result = await removeServer(user.id, hostId, user.id, parsed.data);
    if (result.error) return result;

    if ((await getLocalHostId()) === hostId) await setLocalHostId(null);
    // The history, the notes and the followers were about a server that is gone.
    // None of them cascades, so removing it says so.
    await notes.forgetServer(hostId);
    await recordAudit({
        actorId: user.id,
        action: "host.delete",
        targetType: "host",
        targetId: hostId,
        metadata: { mode: parsed.data.mode, moved: result.moved?.length ?? 0 }
    });
    revalidatePath(SERVERS_PATH);
    return result;
}

/** The owner's server groups, with membership, for the groups panel. */
export async function listHostGroupsAction(): Promise<HostGroupView[]> {
    const user = await requirePermission("system.manage");
    return listHostGroups(user.id);
}

export async function createHostGroupAction(
    name: string
): Promise<{ id?: string; error?: string }> {
    const user = await requirePermission("system.manage");
    try {
        const group = await createHostGroup(user.id, name);
        await recordAudit({
            actorId: user.id,
            action: "host.group.create",
            targetType: "hostGroup",
            targetId: group.id
        });
        revalidatePath(SERVERS_PATH);
        return { id: group.id };
    } catch (caught) {
        return { error: await failure(caught, "errors.groupCreate") };
    }
}

export async function renameHostGroupAction(
    groupId: string,
    name: string
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!z.string().uuid().safeParse(groupId).success)
        return { error: await say("errors.groupNotFound") };
    try {
        await renameHostGroup(user.id, groupId, name);
        revalidatePath(SERVERS_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.groupRename") };
    }
}

/** Delete a group. Its firewall rules go with it - see deleteHostGroup. */
export async function deleteHostGroupAction(groupId: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!z.string().uuid().safeParse(groupId).success)
        return { error: await say("errors.groupNotFound") };
    try {
        await deleteHostGroup(user.id, groupId);
        await recordAudit({
            actorId: user.id,
            action: "host.group.delete",
            targetType: "hostGroup",
            targetId: groupId
        });
        revalidatePath(SERVERS_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.groupDelete") };
    }
}

export async function setHostGroupMembersAction(
    groupId: string,
    hostIds: string[]
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!z.string().uuid().safeParse(groupId).success)
        return { error: await say("errors.groupNotFound") };
    const members = z.array(z.string().uuid()).max(1000).safeParse(hostIds);
    if (!members.success) return { error: await say("errors.pickServers") };
    try {
        await setHostGroupMembers(user.id, groupId, members.data);
        revalidatePath(SERVERS_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "errors.groupSave") };
    }
}

/**
 * What the container store is holding on the machine Polaris runs on.
 *
 * Only that machine: it is the one Polaris can reach through its own daemon,
 * and the one whose disk filling up stops Polaris itself from deploying. Null
 * where the daemon cannot answer, which a screen reads as "cannot say" rather
 * than as "nothing".
 *
 * Behind the same gate as everything else on this screen: what it reports is how
 * the machine Polaris runs on is being used.
 */
export async function hostSpaceAction(): Promise<HostSpace | null> {
    await requirePermission("system.manage");
    return hostSpace().catch(() => null);
}

/** A prune refused because a deploy is fetching or building on the machine. */
const BUSY = "busy" as const;

/**
 * Hand back the room that holds nothing anybody wrote.
 *
 * Audited, because it removes things - even though the things are
 * regenerable. What it can reach is bounded by the daemon's own allowlist, and
 * volumes are not on it.
 */
export async function reclaimHostSpaceAction(): Promise<{ freed?: number; error?: string }> {
    const user = await requirePermission("system.manage");
    const freed = await reclaimHostSpace({ whenIdle: true }).catch((error: unknown) =>
        error instanceof ImageStoreBusy ? BUSY : null
    );
    if (freed === BUSY) return { error: await say("errors.busy") };
    if (freed === null) {
        return { error: await say("errors.wouldNotSay") };
    }
    await recordAudit({
        actorId: user.id,
        action: "server.space.reclaimed",
        targetType: "host",
        targetId: "local",
        metadata: { freed }
    });
    revalidatePath("/apps/servers");
    return { freed };
}

/**
 * Empty the build cache and nothing else - for somebody who looked at the number
 * and wants it gone, without also dropping the images.
 */
export async function reclaimBuildCacheAction(): Promise<{ freed?: number; error?: string }> {
    const user = await requirePermission("system.manage");
    const freed = await reclaimBuildCache({ whenIdle: true }).catch((error: unknown) =>
        error instanceof ImageStoreBusy ? BUSY : null
    );
    if (freed === BUSY) return { error: await say("errors.busy") };
    if (freed === null) {
        return { error: await say("errors.wouldNotSay") };
    }
    await recordAudit({
        actorId: user.id,
        action: "server.buildcache.reclaimed",
        targetType: "host",
        targetId: "local",
        metadata: { freed }
    });
    revalidatePath("/apps/servers");
    return { freed };
}

/**
 * The old Polaris releases this machine could drop, with what that gives back -
 * what the screen shows before anything is removed. Null where the machine
 * would not say.
 */
export async function supersededImagesAction(): Promise<SupersededPlan | null> {
    await requirePermission("system.manage");
    return supersededImagesPlan().catch(() => null);
}

/**
 * Remove the old Polaris releases, on the administrator's say-so only. The set
 * is chosen again here, never taken from the screen.
 */
export async function removeSupersededImagesAction(): Promise<{
    removed?: number;
    refused?: number;
    freed?: number;
    error?: string;
}> {
    const user = await requirePermission("system.manage");
    const done = await removeSupersededImages().catch((error: unknown) =>
        error instanceof ImageStoreBusy ? BUSY : null
    );
    if (done === BUSY) return { error: await say("errors.busy") };
    if (done === null) return { error: await say("errors.wouldNotSay") };
    await recordAudit({
        actorId: user.id,
        action: "server.images.superseded.removed",
        targetType: "host",
        targetId: "local",
        metadata: { removed: done.removed, refused: done.refused, freed: done.bytes }
    });
    revalidatePath("/apps/servers");
    return { removed: done.removed, refused: done.refused, freed: done.bytes };
}

/**
 * Every volume on the machine Polaris runs on, and what it knows about each.
 *
 * The list a person reads before deleting anything, which is the whole point:
 * the alternative on offer everywhere else is a prune that decides for itself.
 */
export async function hostVolumesAction(): Promise<HostVolume[] | null> {
    await requirePermission("system.manage");
    return hostVolumes().catch(() => null);
}

/** The data moves still under way, so a volume a copier holds reads as moving. */
export async function volumeMovesAction(): Promise<{
    moves: ActiveMoveView[];
    canAnswer: boolean;
} | null> {
    const user = await requirePermission("system.manage");
    const moves = await activeMoves().catch(() => null);
    // Removing an original is the storage screen's call, and that screen is admins'.
    return moves ? { moves, canAnswer: user.isAdmin } : null;
}

/** A volume as the engine names it, and a container by its full id. */
const volumeNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/);
const containerIdSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Remove one volume, named in full by whoever is looking at it.
 *
 * Audited with its size, because this is the one thing on the storage screen
 * that does not come back: a rebuilt layer costs time, a deleted volume costs
 * whatever was written in it. The checks that decide whether it may go at all
 * are in `host-volumes.ts`, re-run there at the moment of the call.
 */
export async function removeHostVolumeAction(name: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!volumeNameSchema.safeParse(name).success)
        return { error: await say("errors.invalidRemoval") };
    const volumes = await hostVolumes().catch(() => null);
    const before = volumes?.find((volume) => volume.name === name) ?? null;

    const result = await removeHostVolume(name).catch(() => null);
    if (!result) return { error: await say("errors.wouldNotAnswer") };
    if (!result.ok) return { error: result.reason };

    await recordAudit({
        actorId: user.id,
        action: "server.volume.removed",
        targetType: "volume",
        targetId: name,
        metadata: { bytes: before?.bytes ?? null, project: before?.project ?? null }
    });
    revalidatePath(SERVERS_PATH);
    return {};
}

/** Whether Polaris removes the data of deleted apps on its own. */
export async function leftoverAutoRemoveAction(): Promise<boolean> {
    await requirePermission("system.manage");
    return autoRemoveOn();
}

/** Switch it. Audited: it decides whether data is deleted without anybody pressing. */
export async function setLeftoverAutoRemoveAction(on: boolean): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (typeof on !== "boolean") return { error: await say("errors.notASetting") };
    await setAutoRemove(on);
    await recordAudit({
        actorId: user.id,
        action: "server.volume.autoremove",
        targetType: "host",
        targetId: "local",
        metadata: { on }
    });
    return {};
}

/**
 * Whether this server is shared with containers Polaris did not start, which keeps
 * its clean-up to images and build cache. Found out from what runs there until it
 * is found shared or the operator decides.
 */
export async function sharedHostAction(
    hostId: string
): Promise<{ shared?: boolean; error?: string }> {
    const user = await requirePermission("system.manage");
    const host = (await listHosts(user.id)).find((entry) => entry.id === hostId);
    if (!host) return { error: await say("errors.notYours") };
    return { shared: await isSharedHost(host.id) };
}

/** Switch it. Audited: it decides what a clean-up may remove on that machine. */
export async function setSharedHostAction(
    hostId: string,
    shared: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (typeof shared !== "boolean") return { error: await say("errors.notASetting") };
    const host = (await listHosts(user.id)).find((entry) => entry.id === hostId);
    if (!host) return { error: await say("errors.notYours") };
    if (!(await setSharedHost(host.id, user.id, shared))) return {};
    await recordAudit({
        actorId: user.id,
        action: "server.shared",
        targetType: "host",
        targetId: host.id,
        metadata: { shared }
    });
    return {};
}

/** The containers Polaris deployed here and no longer has a record of. Null when
 *  the machine would not say, which is not the same as none. */
export async function strayContainersAction(): Promise<StrayContainer[] | null> {
    await requirePermission("system.manage");
    return strayContainers().catch(() => null);
}

/**
 * Remove one container Polaris left behind.
 *
 * Audited with what it was, because this is Polaris tidying up after itself and
 * the record of that belongs beside the deploys that made it. The checks that
 * decide whether it may go at all are in `host-containers.ts`, re-run there at
 * the moment of the call - and its volumes are deliberately not taken with it.
 */
export async function removeStrayContainerAction(id: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!containerIdSchema.safeParse(id).success)
        return { error: await say("errors.invalidRemoval") };
    const strays = await strayContainers().catch(() => null);
    const before = strays?.find((entry) => entry.id === id) ?? null;

    const result = await removeStrayContainer(id).catch(() => null);
    if (!result) return { error: await say("errors.wouldNotAnswer") };
    if (!result.ok) return { error: result.reason };

    await recordAudit({
        actorId: user.id,
        action: "server.container.removed",
        targetType: "container",
        targetId: id,
        metadata: {
            name: before?.name ?? null,
            project: before?.project ?? null,
            image: before?.image ?? null
        }
    });
    revalidatePath(SERVERS_PATH);
    return {};
}

/** What removed applications left on this machine besides their data. Null when
 *  the machine or Polaris would not say. */
export async function uninstallLeftoversAction(): Promise<Leftovers | null> {
    await requirePermission("system.manage");
    return hostLeftovers().catch(() => null);
}

/**
 * Remove every non-data leftover of removed applications on this machine, freshly
 * detected rather than taken from the screen. Volumes are never part of it.
 */
export async function cleanUninstallLeftoversAction(): Promise<{
    error?: string;
    removed?: LeftoverCleanup["removed"];
}> {
    const user = await requirePermission("system.manage");
    const result = await cleanLeftovers().catch(() => null);
    if (!result) return { error: await say("errors.wouldNotAnswer") };
    await recordAudit({
        actorId: user.id,
        action: "server.leftovers.cleaned",
        targetType: "system",
        targetId: "local",
        metadata: { ...result.removed, failed: result.failed }
    });
    revalidatePath(SERVERS_PATH);
    if (result.failed > 0) {
        return { error: await say("storage.leftovers.partly"), removed: result.removed };
    }
    return { removed: result.removed };
}

/* -------------------------------------------------------------------------- */
/* The server's own edge                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Whether this server can serve the domains pointed at it.
 *
 * A read, and a slow one - it opens a connection to the machine - so it is asked
 * by the panel that draws the answer rather than by the page, and the screen is
 * complete before it comes back.
 */
export async function serverEdgeAction(hostId: string): Promise<serverEdge.ServerEdgeState> {
    const user = await requirePermission("system.manage");
    return serverEdge.readServerEdge(hostId, user.id);
}

/**
 * Install, or repair, that edge.
 *
 * It replaces the Traefik container, which is a second or two of not serving on a
 * server that already is - so it is a deliberate press with that said next to it,
 * never something a page does on its own.
 */
export async function prepareServerEdgeAction(
    hostId: string
): Promise<{ error?: string; log?: string }> {
    const user = await requirePermission("system.manage");
    const host = (await listHosts(user.id)).find((entry) => entry.id === hostId);
    if (!host) return { error: await say("errors.notYours") };
    try {
        // The same target the deploy pipeline uses, so the proxy network the edge
        // joins is the one deployed containers are already on. Two networks is an
        // edge that cannot reach a single thing it is meant to be routing.
        let log = "";
        await serverEdge.withSetupLock(host.id, async () => {
            const target = await getOrCreateHostTarget(host.id, user.id, host.name);
            await serverEdge.prepareServerEdge(host.id, user.id, target.proxyNetwork, (chunk) => {
                log += chunk;
            });
        });
        await recordAudit({
            actorId: user.id,
            action: "server.edge.prepare",
            targetType: "host",
            targetId: host.id
        });
        revalidatePath(`/apps/servers/${host.id}`);
        return { log: log.slice(-4000) };
    } catch (error) {
        return {
            error: await failure(error, "errors.edgeRefused")
        };
    }
}
