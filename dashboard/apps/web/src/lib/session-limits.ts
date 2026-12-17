/**
 * Session limits and the new-device rule, as the dashboard reads and enforces
 * them. The rules themselves are pure and live in `@polaris/core`
 * (session-limits); this is where the three layers are read, where a session is
 * given or refused a seat, and where a device the account has never used is
 * told apart from one it has.
 *
 * Cost is the constraint. The guard runs on every request, so nothing here is
 * read unless the guard is already writing (a new session, an activity stamp
 * gone stale) or the session is held by one of these rules; the layers are held
 * in memory for a short while; and with nothing configured - every install
 * until somebody opens the screens - a seat check is no query at all.
 *
 * Every read fails open, to the behavior before limits existed. A limit is a
 * restriction, and a database hiccup turning into a locked-out account is the
 * one outcome worse than a limit briefly not applying.
 */

import { cache } from "react";
import * as core from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { cutOffSessions } from "@/lib/session-cutoff";
import { getSetting, setSetting } from "@/lib/setting-store";
import { recordEndedSession, type EndedReason } from "@/lib/ended-sessions";

/** Where a new sign-in over the signed-in cap picks which session to end. */
export const SESSION_LIMIT_PATH = "/oauth/session-limit";

/** Where a device over the in-use cap is offered to take over. */
export const DEVICES_IN_USE_PATH = "/oauth/devices-in-use";

/** How long a layer read is reused. Short: a saved change reaches everybody within it. */
const LAYER_TTL_MS = 30_000;

/** How many accounts' organization layers are held at once. */
const LAYER_CACHE_MAX = 5_000;

/** The most sessions read for one account's seat check. */
const SEAT_READ_MAX = 500;

let instanceLayer: { at: number; layer: core.SessionLimitLayer } | null = null;
const organizationLayers = new Map<string, { at: number; layers: core.SessionLimitLayer[] }>();

/** The instance's layer. Held briefly in memory; a read that fails reads as no limits. */
export async function instanceSessionLimits(): Promise<core.SessionLimitLayer> {
    if (instanceLayer && Date.now() - instanceLayer.at < LAYER_TTL_MS) return instanceLayer.layer;
    try {
        const layer = core.parseSessionLimitLayer(
            await getSetting(core.SESSION_LIMITS_SETTING_KEY)
        );
        instanceLayer = { at: Date.now(), layer };
        return layer;
    } catch (error) {
        console.error("polaris: instance session limits not read:", error);
        return core.EMPTY_SESSION_LIMIT_LAYER;
    }
}

export async function setInstanceSessionLimits(layer: core.SessionLimitLayer): Promise<void> {
    await setSetting(
        core.SESSION_LIMITS_SETTING_KEY,
        core.layerSetsAnything(layer) ? JSON.stringify(layer) : null
    );
    instanceLayer = null;
    organizationLayers.clear();
}

/**
 * The layers of every organization this account owns or is an active member of
 * that sets anything. One query, bounded, and held briefly per account.
 */
export async function organizationSessionLimits(userId: string): Promise<core.SessionLimitLayer[]> {
    const held = organizationLayers.get(userId);
    if (held && Date.now() - held.at < LAYER_TTL_MS) return held.layers;
    try {
        const rows = await prisma.organization.findMany({
            where: {
                sessionLimits: { not: Prisma.DbNull },
                OR: [{ ownerId: userId }, { members: { some: { userId, suspendedAt: null } } }]
            },
            select: { sessionLimits: true },
            take: 200
        });
        const layers = rows
            .map((row) => core.parseSessionLimitLayer(row.sessionLimits))
            .filter(core.layerSetsAnything);
        if (organizationLayers.size >= LAYER_CACHE_MAX) organizationLayers.clear();
        organizationLayers.set(userId, { at: Date.now(), layers });
        return layers;
    } catch (error) {
        console.error("polaris: organization session limits not read:", error);
        return [];
    }
}

/** Forget what is held, after a layer changes. */
export function forgetSessionLimits(): void {
    instanceLayer = null;
    organizationLayers.clear();
}

/** What applies to an account, from the account's own stored layer and the rest. */
export async function sessionLimitsFor(input: {
    userId: string;
    isAdmin: boolean;
    /** The account's own layer as stored (UserSecurity.sessionLimits). */
    account: unknown;
}): Promise<core.EffectiveSessionLimits> {
    const [instance, organizations] = await Promise.all([
        instanceSessionLimits(),
        // An administrator is never held to an organization's layer, so it is not read.
        input.isAdmin ? Promise.resolve([]) : organizationSessionLimits(input.userId)
    ]);
    return core.stackSessionLimits(
        core.sessionLimitLayersFor({
            isAdmin: input.isAdmin,
            instance,
            organizations,
            account: core.parseSessionLimitLayer(input.account)
        })
    );
}

/** The length in minutes the account's limits set for a session on a new device, or null. */
export async function newDeviceMinutesFor(userId: string): Promise<number | null> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true, security: { select: { sessionLimits: true } } }
    });
    const limits = await sessionLimitsFor({
        userId,
        isAdmin: user?.isAdmin === true,
        account: user?.security?.sessionLimits ?? null
    });
    return limits.newDeviceSessionMinutes;
}

/** What a layer inherits from the ones above it, for the screen that edits it. */
export async function inheritedSessionLimits(
    level: "organization" | "account",
    input: { userId: string; isAdmin: boolean }
): Promise<core.EffectiveSessionLimits> {
    const instance = await instanceSessionLimits();
    const layers: core.SessionLimitLayerOf[] = [{ source: "instance", limits: instance }];
    if (level === "account" && !input.isAdmin) {
        for (const limits of await organizationSessionLimits(input.userId))
            layers.push({ source: "organization", limits });
    }
    return core.stackSessionLimits(layers);
}

/** The account's own stored layer. Memoized per request. */
export const accountSessionLimits = cache(
    async (userId: string): Promise<core.SessionLimitLayer> => {
        const row = await prisma.userSecurity.findUnique({
            where: { userId },
            select: { sessionLimits: true }
        });
        return core.parseSessionLimitLayer(row?.sessionLimits ?? null);
    }
);

/** The session columns a seat check reads; all on the row the guard already has. */
export interface SeatState {
    sessionId: string;
    userId: string;
    lastSeenAt: Date;
    limitHeldAt?: Date | null;
    displacedAt?: Date | null;
    browserMark?: string | null;
    machineMark?: string | null;
}

/**
 * Whether the limits are worth reading on this request. Pure, so the common
 * request - a session already in use, stamped within the minute - costs nothing.
 */
export function seatCheckDue(
    state: SeatState,
    input: { firstSight: boolean; touch: boolean; now: number; staleAfterMs: number }
): boolean {
    if (input.firstSight || state.limitHeldAt || state.displacedAt) return true;
    return input.touch && input.now - state.lastSeenAt.getTime() >= input.staleAfterMs;
}

/** The live sessions of an account, other than one, that already hold a seat. */
function seatedWhere(userId: string, sessionId: string, now: Date) {
    return {
        userId,
        sessionId: { not: sessionId },
        limitHeldAt: null,
        session: { expiresAt: { gt: now } }
    } satisfies Prisma.SessionStateWhereInput;
}

type LimitEnded = { id: string; token: string };

/** Take the sessions' rows away, through whichever client the caller holds. */
async function deleteForLimit(
    client: Pick<typeof prisma, "session">,
    userId: string,
    sessionIds: readonly string[]
): Promise<LimitEnded[]> {
    if (sessionIds.length === 0) return [];
    const held = await client.session.findMany({
        where: { userId, id: { in: [...sessionIds] } },
        select: { id: true, token: true }
    });
    if (held.length === 0) return [];
    await client.session.deleteMany({ where: { userId, id: { in: held.map((row) => row.id) } } });
    return held;
}

/** Tell the browsers that held ended sessions why, and record it on the owner's activity. */
async function recordLimitEnded(
    userId: string,
    ended: readonly LimitEnded[],
    reason: EndedReason,
    bySessionId: string
): Promise<void> {
    for (const row of ended) {
        await recordEndedSession({ token: row.token, userId, sessionId: row.id, reason });
        await recordAudit({
            actorId: userId,
            action: "account.session.limit-ended",
            targetType: "session",
            targetId: row.id,
            sessionId: bySessionId,
            metadata: { reason }
        });
    }
}

/**
 * End sessions for a limit: the rows go, the browsers that held them are told why
 * on their next visit, and the owner's activity records it. Answers how many this
 * call actually ended.
 */
export async function endSessionsForLimit(
    userId: string,
    sessionIds: readonly string[],
    reason: EndedReason,
    bySessionId: string
): Promise<number> {
    const ended = await deleteForLimit(prisma, userId, sessionIds);
    await recordLimitEnded(userId, ended, reason, bySessionId);
    return ended.length;
}

/**
 * The signed-in half of a seat check, for a session still held by the cap.
 * Null when the session may go on.
 */
async function signedInSeat(
    state: SeatState,
    limits: core.EffectiveSessionLimits,
    now: Date
): Promise<string | null> {
    if (!state.limitHeldAt) return null;
    const cap = limits.maxSignedIn;
    const { verdict, ended } = await prisma.$transaction(async (tx) => {
        // One seat decision per account at a time: two sign-ins counted at once
        // would each leave the other out and both take the last seat.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.session-seats:${state.userId}`}))`;
        let ended: LimitEnded[] = [];
        if (cap !== null) {
            const seated = await tx.sessionState.count({
                where: seatedWhere(state.userId, state.sessionId, now)
            });
            if (seated >= cap) {
                if (limits.overflow !== "end-oldest") return { verdict: SESSION_LIMIT_PATH, ended };
                // The oldest beyond the newest cap - 1, in an order two racing
                // requests agree on, so they end the same sessions rather than two.
                const excess = await tx.sessionState.findMany({
                    where: seatedWhere(state.userId, state.sessionId, now),
                    orderBy: [{ lastSeenAt: "desc" }, { sessionId: "asc" }],
                    skip: cap - 1,
                    take: SEAT_READ_MAX,
                    select: { sessionId: true }
                });
                ended = await deleteForLimit(
                    tx,
                    state.userId,
                    excess.map((row) => row.sessionId)
                );
                if (excess.length === SEAT_READ_MAX) return { verdict: SESSION_LIMIT_PATH, ended };
            }
        }
        await tx.sessionState.updateMany({
            where: { sessionId: state.sessionId },
            data: { limitHeldAt: null }
        });
        return { verdict: null, ended };
    });
    await recordLimitEnded(state.userId, ended, "replaced", state.sessionId);
    return verdict;
}

/** The devices in use on an account right now, other than this session's. */
export async function devicesInUse(
    state: SeatState,
    limits: core.EffectiveSessionLimits,
    now: Date
): Promise<core.ActiveDevice[]> {
    const rows = await prisma.sessionState.findMany({
        where: {
            ...seatedWhere(state.userId, state.sessionId, now),
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            newDeviceRule: null,
            displacedAt: null,
            lastSeenAt: { gte: new Date(now.getTime() - limits.activeWindowMinutes * 60_000) }
        },
        orderBy: { lastSeenAt: "desc" },
        take: SEAT_READ_MAX,
        select: {
            sessionId: true,
            browserMark: true,
            machineMark: true,
            lastSeenAt: true,
            displacedAt: true
        }
    });
    return core.activeDevices(
        rows,
        now.getTime(),
        limits.activeWindowMinutes,
        core.sessionDeviceIdentity(state)
    );
}

/**
 * The in-use half. Only a request somebody made counts as using a device - a
 * poll or a stream never claims a seat and is never refused one - and a session
 * already holding a seat keeps it without a query.
 */
async function activeSeat(
    state: SeatState,
    limits: core.EffectiveSessionLimits,
    input: { touch: boolean; firstSight: boolean; now: Date }
): Promise<string | null> {
    if (limits.maxActive === null) {
        if (state.displacedAt) {
            await prisma.sessionState.updateMany({
                where: { sessionId: state.sessionId },
                data: { displacedAt: null }
            });
        }
        return null;
    }
    // A device another one took over is paused, and so is one still waiting
    // for a seat: its tabs left open must stop being fed too. A poll or a stream
    // never claims a seat and never writes here - it is only turned away until
    // the device takes one back with a request somebody made.
    if (!input.touch) return state.displacedAt ? DEVICES_IN_USE_PATH : null;
    const cutoff = input.now.getTime() - limits.activeWindowMinutes * 60_000;
    const holdsSeat =
        !input.firstSight && !state.displacedAt && state.lastSeenAt.getTime() >= cutoff;
    if (holdsSeat) return null;
    const devices = await devicesInUse(state, limits, input.now);
    if (devices.length >= limits.maxActive) {
        // Not in use until it gets a seat: without this a session refused on its
        // first request would read as one in steady use on its second.
        if (!state.displacedAt) {
            await prisma.sessionState.updateMany({
                where: { sessionId: state.sessionId, displacedAt: null },
                data: { displacedAt: input.now }
            });
        }
        return DEVICES_IN_USE_PATH;
    }
    if (state.displacedAt) {
        await prisma.sessionState.updateMany({
            where: { sessionId: state.sessionId },
            data: { displacedAt: null, lastSeenAt: input.now }
        });
    }
    return null;
}

/**
 * Give a session its seats, or say where it goes instead. Run after every other
 * gate, so only a session that is otherwise free to go on is ever counted - a
 * sign-in still waiting for approval cannot push the owner's sessions out.
 */
export async function seatVerdict(input: {
    state: SeatState;
    limits: core.EffectiveSessionLimits;
    touch: boolean;
    firstSight: boolean;
    now: Date;
}): Promise<string | null> {
    try {
        return (
            (await signedInSeat(input.state, input.limits, input.now)) ??
            (await activeSeat(input.state, input.limits, input))
        );
    } catch (error) {
        console.error("polaris: session seat not checked:", error);
        return null;
    }
}

/**
 * Take a seat under the in-use cap: the least recently used devices stop being
 * in use - their sessions stay signed in - and this one starts. The caller has
 * already established that the cap is the only thing holding this session.
 */
export async function takeOverSeat(
    state: SeatState,
    limits: core.EffectiveSessionLimits
): Promise<number> {
    if (limits.maxActive === null) return 0;
    const now = new Date();
    const paused = core.devicesToPause(await devicesInUse(state, limits, now), limits.maxActive);
    const ids = paused.flatMap((device) => device.sessionIds);
    if (ids.length > 0) {
        await prisma.sessionState.updateMany({
            where: { userId: state.userId, sessionId: { in: ids } },
            data: { displacedAt: now }
        });
        // The streams those devices already hold open end now; reconnecting
        // meets the guard, which turns a paused device away.
        cutOffSessions(ids);
    }
    await prisma.sessionState.updateMany({
        where: { sessionId: state.sessionId },
        data: { displacedAt: null, lastSeenAt: now }
    });
    await recordAudit({
        actorId: state.userId,
        action: "account.session.took-over",
        targetType: "session",
        targetId: state.sessionId,
        sessionId: state.sessionId,
        metadata: { paused: ids.length }
    });
    return ids.length;
}

/** A session that is past every gate that matters for being trusted to approve. */
function clearedWhere(userId: string, sessionId: string) {
    return {
        userId,
        sessionId: { not: sessionId },
        approval: "approved",
        stepUp: null,
        newDeviceRule: null,
        session: { expiresAt: { gt: new Date() } }
    } satisfies Prisma.SessionStateWhereInput;
}

/**
 * Whether the account has used this device before, and whether it has used any
 * device at all. "Used" means a sign-in that got through: the risk engine's own
 * register of the account's devices, or - for a device from before it kept one -
 * a cleared session that carries the same mark. A sign-in still held by this rule
 * never makes its device known, or retrying would be the way past it.
 */
export async function deviceStanding(
    userId: string,
    sessionId: string,
    marks: readonly string[]
): Promise<{ known: boolean; firstDevice: boolean }> {
    if (marks.length > 0) {
        // Every mark the device shows (its browser's and its computer's): known
        // when any of them is, and never while any of them is flagged.
        const own = await prisma.riskDevice.findMany({
            where: { userId, mark: { in: [...marks] } },
            select: { flaggedAt: true }
        });
        if (own.length > 0) {
            return { known: own.every((row) => row.flaggedAt === null), firstDevice: false };
        }
        const before = await prisma.sessionState.findFirst({
            where: {
                ...clearedWhere(userId, sessionId),
                OR: [{ browserMark: { in: [...marks] } }, { machineMark: { in: [...marks] } }]
            },
            select: { sessionId: true }
        });
        if (before) return { known: true, firstDevice: false };
    }
    // The account's register of the browsers it was signed in from is never
    // pruned, so an account left unused is not taken for one never used.
    const [devices, sessions, browsers] = await Promise.all([
        prisma.riskDevice.count({ where: { userId } }),
        prisma.sessionState.count({
            where: { userId, sessionId: { not: sessionId }, newDeviceRule: null }
        }),
        prisma.accountDevice.count({ where: { userId } })
    ]);
    return { known: false, firstDevice: devices === 0 && sessions === 0 && browsers === 0 };
}

/** Whether another session could approve this one from Account > Sessions. */
export async function hasApprover(userId: string, sessionId: string): Promise<boolean> {
    const found = await prisma.sessionState.findFirst({
        where: { ...clearedWhere(userId, sessionId), limitHeldAt: null },
        select: { sessionId: true }
    });
    return found !== null;
}

/**
 * A new device that cleared what its rule asked: it is one the account knows
 * from now on, and the session owes nothing more.
 */
export async function releaseNewDevice(state: {
    sessionId: string;
    userId: string;
    browserMark?: string | null;
    machineMark?: string | null;
}): Promise<void> {
    try {
        for (const mark of new Set([state.browserMark, state.machineMark])) {
            if (!mark) continue;
            await prisma.riskDevice.upsert({
                where: { userId_mark: { userId: state.userId, mark } },
                create: { userId: state.userId, mark },
                update: { sessions: { increment: 1 }, lastSeenAt: new Date() }
            });
        }
        await prisma.sessionState.updateMany({
            where: { sessionId: state.sessionId },
            data: { newDeviceRule: null }
        });
    } catch (error) {
        console.error("polaris: new device not recorded:", error);
    }
}

/** Shorten a session on a new device to the rule's ceiling, never lengthen it. */
export async function capNewDeviceSession(sessionId: string, minutes: number): Promise<void> {
    await prisma.sessionRisk
        .updateMany({
            where: {
                sessionId,
                OR: [{ ceilingMinutes: null }, { ceilingMinutes: { gt: minutes } }]
            },
            data: { ceilingMinutes: minutes }
        })
        .catch((error: unknown) => console.error("polaris: new device ceiling not set:", error));
}
