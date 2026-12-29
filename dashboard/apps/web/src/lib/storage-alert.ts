/**
 * Telling an administrator that the storage uploads go to has stopped answering.
 *
 * An upload that finds its storage gone is kept on the disk Polaris runs on
 * instead, which is the right thing for the person sending it and the wrong thing
 * to keep quiet about: every file from then on lands somewhere the operator did
 * not choose, and the only trace was a line in a container log nobody reads. So
 * the people who can fix it are told, by name of the storage and in their own
 * language, with the screen that checks it one press away.
 *
 * Said once per storage per window rather than once per upload: a NAS that is off
 * for an afternoon is one notice, not one per photo somebody sent.
 *
 * A storage on the local network is looked for before the notice goes out, and
 * the notice says what that found: that it is off or unplugged, or which device
 * answers instead. One that moved to another address is followed, and that is a
 * notice of its own (`reportStorageMoved`).
 */

import { prisma, VISIBLE_USER } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { resolveCondition } from "@/lib/notification-service";
import { wordsFor } from "@/lib/notifications/notice-words";
import { withTimeout } from "@polaris/core";

/** How long one storage stays announced. In this process only: a second replica
 *  saying it again is a duplicate notice, not a missed one. */
const ANNOUNCE_EVERY_MS = 6 * 60 * 60 * 1000;

const announced = new Map<string, number>();

/** Where an administrator checks and re-points the upload storage. */
const UPLOADS_HREF = "/admin/uploads";

/** How long the search for a storage that stopped answering may hold the notice.
 *  The notice is worth more with the answer in it, and nobody is waiting on it. */
const SEARCH_WAIT_MS = 75_000;

/**
 * Say that `name` would not open and what happened to the file instead - and,
 * since Polaris has just looked for it on the network, what that found.
 *
 * Never throws and never waits on its caller's behalf: an alert that could fail an
 * upload would be worse than no alert.
 */
export async function reportStorageUnreachable(storage: {
    id: string;
    name: string;
    /** It timed out or dropped the connection, rather than refusing the file. */
    stalled?: boolean;
}): Promise<void> {
    const at = announced.get(storage.id);
    if (at !== undefined && Date.now() - at < ANNOUNCE_EVERY_MS) return;
    announced.set(storage.id, Date.now());
    reachable.delete(storage.id);
    try {
        const outcome = await lookFor(storage.id);
        // Found and followed: that is its own notice, sent by the search, and
        // the storage is back. Nothing is unreachable any more.
        if (outcome?.kind === "followed") {
            announced.delete(storage.id);
            return;
        }
        await toAdmins(async (t) => ({
            event: "storage.unreachable",
            title: t("storage.unreachableTitle", { name: storage.name }),
            body: unreachableBody(t, storage.name, outcome, storage.stalled ?? false),
            level: "warning",
            // A slow moment from a device that still answers clears itself:
            // the files move on their own, there is nothing to do.
            actionRequired: !(outcome?.kind === "answering" && storage.stalled),
            // Held as a condition, so the notice closes once the storage takes
            // a file again (`storageReachable`) instead of asking for action
            // after it is over.
            condition: unreachableCondition(storage.id),
            metadata: { connectionId: storage.id }
        }));
    } catch (error) {
        // Nobody could be told this time; the next upload tries again.
        announced.delete(storage.id);
        console.error(
            "storage: could not tell the administrators a storage is unreachable:",
            error
        );
    }
}

type Words = Awaited<ReturnType<typeof wordsFor<"notices">>>;
type Outcome = import("@/lib/storage-whereabouts/follow").SearchOutcome;

/** The search's answer, or null when there is none to give: not a storage it
 *  can look for, or a search that did not finish in time. */
async function lookFor(id: string): Promise<Outcome | null> {
    try {
        const { searchFor } = await import("@/lib/storage-whereabouts/follow");
        return await withTimeout(searchFor(id), SEARCH_WAIT_MS, "the search took too long");
    } catch {
        return null;
    }
}

/** The body of the unreachable notice, with what the search found in it. */
export function unreachableBody(
    t: Words,
    name: string,
    outcome: Outcome | null,
    stalled = false
): string {
    if (outcome?.kind === "gone") return t("storage.unreachableGone", { name });
    // Answering again right after it went quiet is a slow moment, not a sign-in
    // to check: a refused password has its own notice (`reportSignInRefused`).
    if (outcome?.kind === "answering")
        return t(stalled ? "storage.unreachableSlow" : "storage.unreachableAnswering", {
            name,
            address: outcome.address
        });
    if (outcome?.kind === "impostor") {
        return t(outcome.unverified ? "storage.unreachableUnverified" : "storage.unreachableImpostor", {
            name,
            address: outcome.address,
            device: outcome.label ?? outcome.address
        });
    }
    if (outcome?.kind === "candidates") {
        const first = outcome.candidates[0]!;
        return t("storage.unreachableCandidates", {
            name,
            address: first.address,
            device: first.label ?? first.address,
            count: outcome.candidates.length
        });
    }
    return t("storage.unreachableBody", { name });
}

/**
 * Say that a storage's device moved and Polaris now dials it where it went - and
 * ask for the one thing Polaris cannot do from here: a reservation in the router,
 * so the lease does not move again. Named by hardware address, which is what a
 * router's reservation screen lists.
 */
export async function reportStorageMoved(storage: {
    id: string;
    name: string;
    from: string;
    to: string;
    mac: string | null;
}): Promise<void> {
    storageAnswered(storage.id);
    try {
        await toAdmins(async (t) => ({
            event: "storage.moved",
            title: t("storage.movedTitle", { name: storage.name }),
            body: storage.mac
                ? t("storage.movedBody", { ...storage, mac: storage.mac })
                : t("storage.movedBodyNoMac", storage),
            level: "info"
        }));
    } catch (error) {
        console.error("storage: could not tell the administrators a storage moved:", error);
    }
}

/** One notice to every administrator, in each one's language. */
async function toAdmins(
    say: (t: Words) => Promise<{
        event: "storage.unreachable" | "storage.moved";
        title: string;
        body: string;
        level: "warning" | "info";
        actionRequired?: boolean;
        condition?: string;
        metadata?: Record<string, unknown>;
    }>
): Promise<void> {
    const admins = await prisma.user.findMany({
        where: { isAdmin: true, ...VISIBLE_USER },
        select: { id: true }
    });
    await Promise.allSettled(
        admins.map(async (admin) => {
            const words = await say(await wordsFor(admin.id, "notices"));
            return notify({
                userId: admin.id,
                event: words.event,
                title: words.title,
                body: words.body,
                audience: "admins",
                level: words.level,
                actionRequired: words.actionRequired ?? true,
                href: UPLOADS_HREF,
                ...(words.condition ? { condition: words.condition } : {}),
                ...(words.metadata ? { metadata: words.metadata } : {})
            });
        })
    );
}

/** The storage answered again, so the next time it goes away is news. */
export function storageAnswered(id: string): void {
    announced.delete(id);
}

/** The condition an unreachable storage holds on the bell. */
export function unreachableCondition(id: string): string {
    return `storage.unreachable:${id}`;
}

/** Storages whose unreachable notice is known closed in this process. */
const reachable = new Set<string>();

/**
 * The storage took a file: the unreachable notice about it is over. One write per
 * storage per process, so it also closes a notice raised before a restart - and
 * one written before notices were held as conditions, which carries no key and
 * would otherwise ask for action forever. Never throws.
 */
export async function storageReachable(storage: { id: string; name: string }): Promise<void> {
    if (reachable.has(storage.id)) return;
    reachable.add(storage.id);
    try {
        await resolveCondition(unreachableCondition(storage.id));
        await prisma.notification.updateMany({
            where: {
                type: "storage.unreachable",
                conditionKey: null,
                actionRequired: true,
                href: UPLOADS_HREF,
                title: { contains: storage.name }
            },
            data: { actionRequired: false, readAt: new Date() }
        });
    } catch (error) {
        reachable.delete(storage.id);
        console.error("storage: could not close the unreachable notice:", error);
    }
}

// --- a storage that will not sign in --------------------------------------------

/** Why a storage connection would not open: the device at its address is not
 *  the one it remembers, who it is could not be checked, it turned down the
 *  saved password, or nothing answered. */
export type SignInRefusal = "identity" | "unverified" | "auth" | "unreachable";

/** The condition a refused storage holds on the bell, one per connection and
 *  administrator. Stored with the notice, so a restart rewrites the same row
 *  instead of announcing the same refusal again. */
export function signInCondition(id: string): string {
    return `storage.signin:${id}`;
}

/** How often the same refusal is written again. Every failed browse would
 *  otherwise be a database write. In this process only: the condition in the
 *  database is what keeps a restart from saying it twice. */
const REFUSAL_EVERY_MS = 10 * 60 * 1000;

const refused = new Map<string, { cause: SignInRefusal; at: number }>();
/** Connections whose condition is known closed in this process. */
const closed = new Set<string>();

const AUTH_FAILURE =
    /logon|log on|auth|password|credential|access denied|permission denied|unauthori[sz]ed|forbidden|\b40[13]\b/i;

/** What a refusal was, from the error the sign-in threw. Read by shape rather
 *  than by class: the whereabouts module imports this one. */
export function refusalOf(error: unknown): {
    cause: SignInRefusal;
    address: string | null;
    device: string | null;
} {
    const refusal = error as { name?: unknown; refusal?: unknown; address?: unknown; label?: unknown };
    if (refusal?.name === "DeviceNotConfirmed") {
        const address = typeof refusal.address === "string" ? refusal.address : null;
        const device = typeof refusal.label === "string" ? refusal.label : null;
        const cause =
            refusal.refusal === "different"
                ? "identity"
                : refusal.refusal === "unverified"
                  ? "unverified"
                  : "unreachable";
        return { cause, address, device };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { cause: AUTH_FAILURE.test(message) ? "auth" : "unreachable", address: null, device: null };
}

/**
 * Tell the administrators a storage connection would not sign in, and why - the
 * storage named, the real cause, and the screen with the button that fixes it.
 * Raised as a condition, so it is one notice for as long as it lasts, across
 * restarts, and `storageSignedIn` closes it.
 *
 * Never throws: it runs on the path of a browse that already failed.
 */
export async function reportSignInRefused(
    storage: { id: string; name: string; followed: boolean },
    error: unknown
): Promise<void> {
    const { cause, address, device } = refusalOf(error);
    const last = refused.get(storage.id);
    if (last && last.cause === cause && Date.now() - last.at < REFUSAL_EVERY_MS) return;
    refused.set(storage.id, { cause, at: Date.now() });
    closed.delete(storage.id);
    const where = address ?? storage.name;
    try {
        const admins = await prisma.user.findMany({
            where: { isAdmin: true, ...VISIBLE_USER },
            select: { id: true }
        });
        await Promise.allSettled(
            admins.map(async (admin) => {
                const t = await wordsFor(admin.id, "notices");
                const words = { name: storage.name, address: where, device: device ?? where };
                return notify({
                    userId: admin.id,
                    event: "storage.unreachable",
                    title: t("storage.signInRefusedTitle", words),
                    body:
                        cause === "identity"
                            ? t("storage.signInIdentityBody", words)
                            : cause === "unverified"
                              ? t("storage.signInUnverifiedBody", words)
                              : cause === "auth"
                              ? t("storage.signInAuthBody", words)
                              : t("storage.signInUnreachableBody", words),
                    audience: "admins",
                    level: "warning",
                    actionRequired: true,
                    // The uploads screen is where a followed NAS is confirmed or
                    // re-pointed; anything else is fixed in its Drive settings.
                    href: storage.followed ? UPLOADS_HREF : "/drive",
                    condition: signInCondition(storage.id),
                    // A different cause than before is news, not the same notice.
                    resurface: last !== undefined && last.cause !== cause,
                    metadata: { connectionId: storage.id, cause, address, device }
                });
            })
        );
    } catch (failure) {
        refused.delete(storage.id);
        console.error("storage: could not tell the administrators a storage refused:", failure);
    }
}

/** The storage signed in: whatever refusal was on the bell for it is over. One
 *  write per connection per process, which also closes one raised before a
 *  restart. */
export async function storageSignedIn(id: string): Promise<void> {
    if (closed.has(id)) return;
    closed.add(id);
    refused.delete(id);
    await resolveCondition(signInCondition(id));
}

/** A refusal still open on the bell for one connection, as a screen shows it. */
export interface SignInState {
    readonly cause: SignInRefusal;
    readonly address: string | null;
    readonly device: string | null;
    /** ISO time it was last said. */
    readonly at: string;
}

/** The most rows one read takes: the condition is one row per administrator,
 *  and a handful of connections times a handful of administrators is far under. */
const OPEN_REFUSALS_TAKE = 500;

/**
 * The sign-in refusals still open for these connections, keyed by connection id.
 * A connection that is absent has none open: its last sign-in worked, or it has
 * not been refused since this was recorded.
 *
 * Read from the condition the refusal raised, so it is there right after a
 * restart, before anything has tried the storage again. One bounded read on the
 * condition key index. Never throws: an empty map is "nothing known".
 */
export async function openSignInRefusals(
    ids: readonly string[]
): Promise<Map<string, SignInState>> {
    const states = new Map<string, SignInState>();
    if (ids.length === 0) return states;
    try {
        const rows = await prisma.notification.findMany({
            where: { conditionKey: { in: ids.map(signInCondition) } },
            orderBy: { id: "desc" },
            take: OPEN_REFUSALS_TAKE,
            select: { conditionKey: true, metadata: true, createdAt: true, updatedAt: true }
        });
        for (const row of rows) {
            const id = row.conditionKey?.slice(signInCondition("").length);
            if (!id || states.has(id)) continue;
            const state = signInStateOf(row.metadata, row.updatedAt ?? row.createdAt);
            if (state) states.set(id, state);
        }
    } catch (error) {
        console.error("storage: could not read the open sign-in refusals:", error);
    }
    return states;
}

const CAUSES: readonly SignInRefusal[] = ["identity", "unverified", "auth", "unreachable"];

/** A refusal's stored metadata, read back. Null when it does not say a cause. */
function signInStateOf(metadata: string | null, at: Date): SignInState | null {
    let parsed: unknown;
    try {
        parsed = metadata ? JSON.parse(metadata) : null;
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const fields = parsed as { cause?: unknown; address?: unknown; device?: unknown };
    const cause = CAUSES.find((one) => one === fields.cause);
    if (!cause) return null;
    return {
        cause,
        address: typeof fields.address === "string" ? fields.address : null,
        device: typeof fields.device === "string" ? fields.device : null,
        at: at.toISOString()
    };
}
