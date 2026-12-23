/**
 * The two screens a session limit sends somebody to - pick a session to end, or
 * take over from a device in use - and the actions on them.
 *
 * Both resolve the session without the guard's redirect (they are where it
 * redirects to) and then ask the guard itself, so the page and the gate can never
 * disagree: the page is shown only while the guard's one objection is this limit,
 * and anything else the guard says - a lock, an approval, a second step - wins.
 * A session the limit no longer holds is sent home, which is how both screens
 * end.
 */

import { prisma } from "@polaris/db";
import * as seats from "@/lib/session-limits";
import { resolveSession } from "@/lib/session";
import { withReturn } from "@/lib/safe-redirect";
import { guardSession } from "@/lib/session-guard";
import { describeOrigin } from "@/lib/session-directory";

export type SeatGate = typeof seats.SESSION_LIMIT_PATH | typeof seats.DEVICES_IN_USE_PATH;

/** A session or device on either screen, already described. */
export interface SeatRow {
    readonly id: string;
    readonly origin: string;
    readonly host: string | null;
    readonly lastSeenAt: string;
}

/**
 * The session this request holds, when the guard's one objection is `gate`;
 * otherwise where to send it instead: `back` once nothing holds it, or the next
 * gate, which carries `back` on.
 */
export async function heldAt(
    gate: SeatGate,
    touch: boolean,
    back = "/"
): Promise<
    | { held: true; session: NonNullable<Awaited<ReturnType<typeof resolveSession>>> }
    | { held: false; redirect: string }
> {
    const session = await resolveSession();
    if (!session) return { held: false, redirect: withReturn("/oauth/login", back) };
    const verdict = await guardSession({
        userId: session.id,
        sessionId: session.sessionId,
        sessionCreatedAt: session.sessionCreatedAt,
        touch
    });
    if (verdict.ok) return { held: false, redirect: back };
    if (verdict.redirect !== gate)
        return { held: false, redirect: withReturn(verdict.redirect, back) };
    return { held: true, session };
}

/** The limits that apply to this session's account. */
export async function limitsOf(session: { id: string; isAdmin: boolean }) {
    return seats.sessionLimitsFor({
        userId: session.id,
        isAdmin: session.isAdmin,
        account: await seats.accountSessionLimits(session.id)
    });
}

const DESCRIBED = {
    sessionId: true,
    lastSeenAt: true,
    ip: true,
    country: true,
    userAgent: true,
    userAgentBrands: true,
    userAgentPlatform: true,
    host: true
} as const;

function described(row: {
    sessionId: string;
    lastSeenAt: Date;
    ip: string | null;
    country: string | null;
    userAgent: string | null;
    userAgentBrands: string | null;
    userAgentPlatform: string | null;
    host: string | null;
}): SeatRow {
    return {
        id: row.sessionId,
        origin: describeOrigin(
            row.ip,
            row.country,
            row.userAgent,
            row.userAgentBrands,
            row.userAgentPlatform
        ),
        host: row.host,
        lastSeenAt: row.lastSeenAt.toISOString()
    };
}

/** The account's other signed-in sessions, the most recently used first. */
export async function signedInSessions(userId: string, sessionId: string): Promise<SeatRow[]> {
    const rows = await prisma.sessionState.findMany({
        where: {
            userId,
            sessionId: { not: sessionId },
            limitHeldAt: null,
            session: { expiresAt: { gt: new Date() } }
        },
        orderBy: { lastSeenAt: "desc" },
        take: 100,
        select: DESCRIBED
    });
    return rows.map(described);
}

/** The seat-check columns of this session's row. */
export async function seatStateOf(sessionId: string): Promise<seats.SeatState | null> {
    return prisma.sessionState.findUnique({
        where: { sessionId },
        select: {
            sessionId: true,
            userId: true,
            lastSeenAt: true,
            limitHeldAt: true,
            displacedAt: true,
            browserMark: true,
            machineMark: true
        }
    });
}

/** The devices in use now, each described by its most recently used session. */
export async function devicesInUseNow(
    state: seats.SeatState,
    limits: Awaited<ReturnType<typeof limitsOf>>
): Promise<SeatRow[]> {
    const devices = await seats.devicesInUse(state, limits, new Date());
    if (devices.length === 0) return [];
    const rows = await prisma.sessionState.findMany({
        where: {
            userId: state.userId,
            sessionId: { in: devices.map((device) => device.sessionIds[0]!) }
        },
        select: DESCRIBED
    });
    const byId = new Map(rows.map((row) => [row.sessionId, row]));
    return devices.flatMap((device) => {
        const row = byId.get(device.sessionIds[0]!);
        return row ? [{ ...described(row), lastSeenAt: device.lastSeenAt.toISOString() }] : [];
    });
}
