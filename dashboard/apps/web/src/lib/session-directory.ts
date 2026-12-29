/**
 * The user's own session list: what is signed in, from where, and what to do
 * about it - and, for a browser the account stopped asking for a code, what else
 * that same browser holds. Every read and write is scoped by the owning user, so
 * one account can never see or end another's sessions.
 *
 * Device names come from the stored user-agent. That string is client-supplied
 * and can say anything, so it is only ever used as a label - never as an input to
 * a decision - and is rendered as a short summary rather than echoed raw. It is
 * also what groups one device's things together, which is a comparison between
 * two claims and is presented as one.
 */

import { storedReasons } from "@/lib/session-risk/engine";
import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { recordAudit } from "@/lib/audit-service";
import { revokeAllDeviceSessions } from "@/lib/device-sessions/sessions";
import { revokeExtensionSessions } from "@/lib/extension/sessions";
import { networkPublicIp } from "@/lib/network-service";
import { sessionClient, sessionDevice } from "@/lib/session-device";
import { listUserPasskeys, type PasskeyView } from "@/lib/passkey-directory";
import { notifySessionOpened, notifySessionsClosed } from "@/lib/notifications/session-events";
import {
    addressPinned,
    describeDevice,
    isHandheld,
    isIpv4,
    isPrivateIp,
    sessionName,
    type AddressPinScope,
    type SignInRecord
} from "@polaris/core";
import {
    sessionApproval,
    sessionSignIn,
    sessionUserAgent,
    type SessionApproval
} from "@/lib/session-row";
import {
    clientHost,
    clientIp,
    clientUserAgent,
    clientUserAgentBrands,
    clientUserAgentPlatform
} from "@/lib/request-context";
import {
    adoptTrustedDevice,
    currentTrustedDevice,
    listTrustedDevices,
    TRUST_DEVICE_COOKIE_NAMES,
    verifyQuickPin,
    type TrustedDeviceView
} from "@polaris/auth";
import { readerWords } from "@/lib/i18n/reader-words";

/**
 * The device that answered for a session, as its row shows it.
 *
 * The label is what was recorded when the answer was given, not what that device
 * is called now: it has to survive being signed out, and a session that no longer
 * exists cannot be asked what it was. `sessionId` is kept so the history of that
 * device can be opened while it is still around, and `live` says whether it is.
 */
export interface SessionAuthorizer {
    sessionId: string;
    device: string;
    /** Whether that session is still signed in. */
    live: boolean;
    /** Whether it is the session reading this list. */
    current: boolean;
}

export interface SessionView {
    id: string;
    /** Whether this is the session making the request. */
    current: boolean;
    approval: SessionApproval;
    locked: boolean;
    /** What this session is called - "Pegasus" - so a row can be pointed at in a
     *  sentence. Worked out from the id and never stored; see `sessionName`. */
    name: string;
    device: string;
    /** The same claim as `device`, split so a table can column it and draw the
     *  marks. Versions are null where the client stated none. */
    browser: string;
    browserVersion: string | null;
    os: string;
    osVersion: string | null;
    ip: string | null;
    /** The address this network reaches the internet from, set only when `ip` is
     *  a local one. A row that says 10.0.1.131 and nothing else cannot be
     *  connected with the rows for the same device seen from outside. */
    publicIp: string | null;
    country: string | null;
    /** Which of this deployment's names the session was opened on, when it was
     *  recorded. Null for sessions older than the column. */
    host: string | null;
    /** How this session proved who it was. Both halves are null on a session
     *  opened before Polaris recorded it, which reads as unknown rather than as
     *  a sign-in that skipped everything. */
    signIn: SignInRecord;
    /** The device that let this session in, for the two sign-ins somebody else
     *  answers: one approved from this list, one let through by scanning its
     *  code. Null for every other session, which is most of them. */
    authorizedBy: SessionAuthorizer | null;
    lastSeenAt: string;
    createdAt: string;
    expiresAt: string;
    /**
     * Whether this one session is tied to the address it was opened at.
     *
     * Three answers rather than two. Null is "whatever the account says", which
     * is what nearly every session holds and what lets the account-wide rule mean
     * anything; true and false are a deliberate statement about this device - the
     * desk it never leaves, or the laptop that lives on whichever network its
     * owner is standing in.
     */
    pinToAddress: boolean | null;
    /** What the account's own rule decides for this session, so a row can say
     *  what "whatever the account says" currently amounts to. */
    pinnedByRule: boolean;
    /** The device Polaris Desktop says this session runs on, per account, and
     *  the computer's name it reported. Null for browsers and older apps. */
    deviceKey: string | null;
    deviceName: string | null;
    /** The physical device this session was proven to be on
     *  (`device-sessions/device-registry`), or null until it is placed. */
    deviceId?: string | null;
    /** The risk engine's standing (lib/session-risk): level, the codes behind it,
     *  and the device's trust state. Null for a session it has not judged. */
    risk?: { level: string; score: number; reasons: string[]; deviceState: string | null } | null;
}

/** One line describing where a sign-in came from, for a notification body. */
export function describeOrigin(
    ip: string | undefined | null,
    country: string | null,
    userAgent: string | undefined | null,
    brands?: string | null,
    platform?: string | null
): string {
    const device = describeDevice(userAgent, brands, platform);
    const where = [ip || null, country].filter(Boolean).join(" - ");
    return where ? `${device} - ${where}` : device;
}

/** The most session ids one "ended several" entry lists. */
const ENDED_IDS_MAX = 200;

/** Every live session a user holds, newest first, as stored. */
async function liveSessionRows(userId: string, only?: readonly string[]) {
    return prisma.session.findMany({
        where: {
            userId,
            expiresAt: { gt: new Date() },
            // A sign-in that still owes a factor is not a signed-in device. One
            // waiting for approval stays, since it is answered from this list.
            OR: [
                { state: { is: null } },
                { state: { is: { signInIncomplete: false } } },
                { state: { is: { approval: "pending" } } }
            ],
            ...(only ? { id: { in: [...only] } } : {})
        },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            createdAt: true,
            expiresAt: true,
            ipAddress: true,
            userAgent: true,
            state: {
                include: {
                    risk: { select: { level: true, score: true, reasons: true, deviceState: true } }
                }
            }
        }
    });
}

/** The ids in a set, for the questions a row asks about the other rows - whether
 *  the session that let it in is still one of them. */
function idsOf(rows: readonly { id: string }[]): ReadonlySet<string> {
    return new Set(rows.map((row) => row.id));
}

type SessionRow = Awaited<ReturnType<typeof liveSessionRows>>[number];

/**
 * The address this network is seen at from outside, but only when a list holds
 * something it applies to.
 *
 * A local address is the whole truth about where a device is and says nothing
 * about where it is on the internet, so it is paired with the public one - and
 * a list with no local address in it never pays for the lookup.
 *
 * A failure costs the second address and nothing else. This is the page somebody
 * opens when they think their account is being used by somebody else, and it
 * refusing to draw because a detail could not be resolved would be the worst
 * possible moment for it.
 */
async function pairedPublicIp(addresses: readonly (string | null)[]): Promise<string | null> {
    if (!addresses.some((ip) => ip && isLocalAddress(ip))) return null;
    return networkPublicIp().catch(() => null);
}

/** Whether an address is one only this network can reach. Deliberately narrow:
 *  a value that is not an IPv4 literal at all gets no public address hung off
 *  it, since an unparsed string is not evidence of anything. */
function isLocalAddress(ip: string): boolean {
    return isIpv4(ip) && isPrivateIp(ip);
}

function toSessionView(
    row: SessionRow,
    currentSessionId: string,
    publicIp: string | null,
    liveIds: ReadonlySet<string>,
    pinScope: AddressPinScope
): SessionView {
    const ip = row.state?.ip ?? row.ipAddress;
    const authorizerId = row.state?.authorizedBySessionId ?? null;
    const client = sessionClient(row);
    return {
        id: row.id,
        current: row.id === currentSessionId,
        approval: sessionApproval(row.state?.approval),
        locked: row.state?.lockedAt != null,
        name: sessionName(row.id),
        device: client.label,
        browser: client.browser,
        browserVersion: client.browserVersion,
        os: client.os,
        osVersion: client.osVersion,
        ip,
        publicIp: ip && isLocalAddress(ip) ? publicIp : null,
        country: row.state?.country ?? null,
        host: row.state?.host ?? null,
        signIn: sessionSignIn(row.state),
        // The id alone is not enough to name the device - the session that gave
        // the answer may be gone - so the stored label is what is shown, and the
        // id only decides whether its history can still be opened.
        authorizedBy: authorizerId
            ? {
                  sessionId: authorizerId,
                  device: row.state?.authorizedByDevice ?? "A device that is no longer signed in",
                  live: liveIds.has(authorizerId),
                  current: authorizerId === currentSessionId
              }
            : null,
        lastSeenAt: (row.state?.lastSeenAt ?? row.createdAt).toISOString(),
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        pinToAddress: row.state?.pinToAddress ?? null,
        deviceKey: row.state?.deviceKey ?? null,
        deviceName: row.state?.deviceName ?? null,
        deviceId: row.state?.deviceId ?? null,
        risk: row.state?.risk
            ? {
                  level: row.state.risk.level,
                  score: row.state.risk.score,
                  reasons: storedReasons(row.state.risk.reasons).map((reason) => reason.code),
                  deviceState: row.state.risk.deviceState
              }
            : null,
        pinnedByRule: addressPinned(
            { bindClient: true, pinScope, pinThisSession: null },
            { os: client.os, browser: client.browser, ip, handheld: isHandheld(client.os) }
        )
    };
}

/**
 * Every live session for a user, newest first, with the current one flagged.
 *
 * Everything the account holds, not everything on one address: a deployment
 * answers on several names and the cookie is host-only, so the same person is
 * usually signed in more than once and every one of those is theirs to see.
 *
 * `currentSessionId` only decides which row is labeled, so an administrator
 * reading somebody else's list passes their own and gets no match, which is
 * exactly right - none of those sessions is the one they are reading from.
 */
/** Which of the sessions that let these rows in are still live, for a list read
 *  only in part - where the rows alone cannot say. */
async function liveAuthorizers(
    userId: string,
    rows: readonly SessionRow[]
): Promise<ReadonlySet<string>> {
    const ids = [...new Set(rows.flatMap((row) => row.state?.authorizedBySessionId ?? []))];
    if (ids.length === 0) return new Set();
    const live = await prisma.session.findMany({
        where: { userId, id: { in: ids }, expiresAt: { gt: new Date() } },
        select: { id: true }
    });
    return idsOf(live);
}

/** What the account's own rule says about addresses, defaulted for an account
 *  that has never opened Security. */
async function addressPinScope(userId: string): Promise<AddressPinScope> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { pinSessionsToAddress: true }
    });
    return (row?.pinSessionsToAddress ?? "off") as AddressPinScope;
}

export async function listUserSessions(
    userId: string,
    currentSessionId: string,
    only?: readonly string[]
): Promise<SessionView[]> {
    const rows = await liveSessionRows(userId, only);
    const publicIp = await pairedPublicIp(rows.map((row) => row.state?.ip ?? row.ipAddress));
    const live = only ? await liveAuthorizers(userId, rows) : idsOf(rows);
    const pinScope = await addressPinScope(userId);
    return rows.map((row) => toSessionView(row, currentSessionId, publicIp, live, pinScope));
}

/**
 * The addresses an account is signed in from right now, newest session first and
 * each one only once.
 *
 * For the fields that ask which address somebody connects from. The operator
 * filling one in is not sitting on that person's line, so the alternative is
 * asking them over chat and retyping it - while the account itself has already
 * told Polaris where it reaches this dashboard from.
 *
 * A suggestion and never more than one: where somebody reads the dashboard is
 * usually where they play, and the field it fills stays editable for when it is
 * not.
 */
export async function userSessionAddresses(userId: string): Promise<string[]> {
    const rows = await liveSessionRows(userId);
    const addresses = new Set<string>();
    for (const row of rows) {
        const ip = row.state?.ip ?? row.ipAddress;
        if (ip) addresses.add(ip);
    }
    return [...addresses];
}

/**
 * How one session proved who it was, for the code that has to hand that on.
 *
 * Arming or dropping an authenticator replaces the session it was done from, and
 * the replacement is the same person, still signed in the way they signed in - so
 * the record has to travel with them or the screen that says where sessions came
 * from would lose the one the reader is sitting at.
 */
export async function sessionSignInRecord(
    userId: string,
    sessionId: string
): Promise<SignInRecord & { keyVouched: boolean }> {
    const state = await prisma.sessionState.findFirst({
        where: { sessionId, userId },
        select: { signInMethod: true, secondFactor: true, keyVouched: true }
    });
    return { ...sessionSignIn(state), keyVouched: state?.keyVouched === true };
}

/**
 * A browser allowed to skip the second-factor challenge for as long as the
 * account's security profile keeps, as the account page shows it.
 *
 * Deliberately the same shape a session is described in - the same label from
 * the same user-agent, the same address and domain - because to the person
 * reading the page these are the same devices in two lists, and two vocabularies
 * for one laptop is how a security screen stops being read.
 */
export interface TrustedDeviceRow {
    id: string;
    current: boolean;
    device: string;
    ip: string | null;
    /** The address this network reaches the internet from, when `ip` is local. */
    publicIp: string | null;
    host: string | null;
    /** Null for a pass granted before Polaris recorded what the device was. */
    rememberedAt: string | null;
    lastSeenAt: string | null;
    expiresAt: string;
}

/**
 * Every pass this account holds, newest first, with the one this browser is
 * using flagged.
 *
 * The flag is read from the request's own cookie, so it only ever means "the
 * screen you are looking at" - an administrator reading another account's page
 * would match nothing, which is right.
 *
 * The same cookie is what lets a nameless pass be named: the browser holding it
 * is the one asking for this page, so before the list is built it is offered the
 * description its own request carries. Nothing else can name a pass granted
 * before Polaris described them - the rest wait until they are next signed in
 * with.
 */
export async function listTrustedDeviceRows(userId: string): Promise<TrustedDeviceRow[]> {
    return trustedDeviceRows(await trustedDeviceViews(userId));
}

/** Passes as the screen lists them: labeled, with a local address paired with
 *  the network's public one. */
export async function trustedDeviceRows(
    devices: readonly TrustedDeviceView[]
): Promise<TrustedDeviceRow[]> {
    const publicIp = await pairedPublicIp(devices.map((device) => device.ip));
    return devices.map((device) => toTrustedDeviceRow(device, publicIp));
}

/** The pass the browser asking holds for this account, read from its own cookie
 *  - so it only ever means "the screen you are looking at". Reads, never writes. */
export async function heldTrustedDevice(userId: string): Promise<string | null> {
    const jar = await cookies();
    const held = TRUST_DEVICE_COOKIE_NAMES.map((name) => jar.get(name)?.value).find(Boolean);
    return currentTrustedDevice(held, userId);
}

/** The passes this account holds, with the one this browser is on resolved and
 *  described. Kept apart from the mapping above because the raw user-agent goes
 *  no further than this module, and matching a device needs it. */
async function trustedDeviceViews(userId: string): Promise<TrustedDeviceView[]> {
    return listTrustedDevices(userId, await describeHeldTrustedDevice(userId));
}

/**
 * Offer this browser's own pass the description its request carries, so a pass
 * granted before Polaris described them gets a name the moment its browser
 * opens the list - the one write the list's first read does. Returns the pass
 * it held, or null.
 */
export async function describeHeldTrustedDevice(userId: string): Promise<string | null> {
    const current = await heldTrustedDevice(userId);
    if (current) {
        const [userAgent, userAgentBrands, userAgentPlatform, ip, host] = await Promise.all([
            clientUserAgent(),
            clientUserAgentBrands(),
            clientUserAgentPlatform(),
            clientIp(),
            clientHost()
        ]);
        await adoptTrustedDevice(userId, current, {
            userAgent,
            userAgentBrands,
            userAgentPlatform,
            ip,
            host
        });
    }
    return current;
}

function toTrustedDeviceRow(device: TrustedDeviceView, publicIp: string | null): TrustedDeviceRow {
    return {
        id: device.id,
        current: device.current,
        device: describeDevice(device.userAgent, device.userAgentBrands, device.userAgentPlatform),
        ip: device.ip,
        publicIp: device.ip && isLocalAddress(device.ip) ? publicIp : null,
        host: device.host,
        rememberedAt: device.rememberedAt,
        lastSeenAt: device.lastSeenAt,
        expiresAt: device.expiresAt
    };
}

/**
 * One remembered device and everything this account holds on it: the pass
 * itself, the sessions open on it, and the passkeys it registered.
 *
 * The three are held together by the browser's own description of itself,
 * because it is the only thing the same device presents on every one of this
 * deployment's names. A session cookie is host-only and a passkey is bound to
 * one address, so the laptop signed in on polaris.local and on the domain is two
 * sessions and possibly two credentials, and a person deciding what to take away
 * from a device they no longer have needs all of it in one place rather than
 * spread across two screens by an accident of hostnames.
 *
 * The match is exact and it is a match on a claim: two machines running the same
 * browser on the same operating-system version report themselves identically and
 * are grouped as one device here. That is the direction worth erring in - this
 * exists to take access away, and taking away one session too many costs a
 * sign-in, while missing one leaves the device that was lost signed in. The
 * screen says so rather than presenting the grouping as a fact.
 */
export interface TrustedDeviceDetail {
    device: TrustedDeviceRow;
    /** False when the pass carries no description, so nothing can be attributed
     *  to it. The pass can still be ended, which is the point of listing it. */
    identified: boolean;
    /** Every live session opened by this browser, on every name Polaris answers
     *  on - which is the whole reason this is not a filter of one host. */
    sessions: SessionView[];
    passkeys: PasskeyView[];
}

export async function trustedDeviceDetail(
    userId: string,
    currentSessionId: string,
    identifier: string
): Promise<TrustedDeviceDetail | null> {
    const view = (await trustedDeviceViews(userId)).find((device) => device.id === identifier);
    if (!view) return null;
    const userAgent = view.userAgent;
    if (!userAgent) {
        const device = toTrustedDeviceRow(view, await pairedPublicIp([view.ip]));
        return { device, identified: false, sessions: [], passkeys: [] };
    }

    const [rows, passkeys] = await Promise.all([
        liveSessionRows(userId),
        listUserPasskeys(userId, userAgent)
    ]);
    const matched = rows.filter((row) => sessionUserAgent(row) === userAgent);
    const publicIp = await pairedPublicIp([
        view.ip,
        ...matched.map((row) => row.state?.ip ?? row.ipAddress)
    ]);
    const live = idsOf(rows);
    const pinScope = await addressPinScope(userId);
    return {
        device: toTrustedDeviceRow(view, publicIp),
        identified: true,
        // Judged against every live session, not only the ones this device holds:
        // the answer that let one of them in usually came from another device.
        sessions: matched.map((row) =>
            toSessionView(row, currentSessionId, publicIp, live, pinScope)
        ),
        passkeys
    };
}

/**
 * End every session this browser has open, on every name it opened one on.
 *
 * The current session is not spared. Signing a device out is the thing somebody
 * reaches for about the device in their hand as readily as about the one they
 * lost, and refusing to include the session they are reading from would leave
 * exactly the session they meant to end. The caller is told it happened so it
 * can drop the cookie and send them to sign in again.
 */
export async function revokeDeviceSessions(
    userId: string,
    currentSessionId: string,
    identifier: string
): Promise<{ count: number; endedCurrent: boolean }> {
    const detail = await trustedDeviceDetail(userId, currentSessionId, identifier);
    if (!detail || detail.sessions.length === 0) return { count: 0, endedCurrent: false };
    const ids = detail.sessions.map((session) => session.id);
    const { count } = await prisma.session.deleteMany({ where: { userId, id: { in: ids } } });
    if (count > 0) {
        await recordAudit({
            actorId: userId,
            action: "account.session.revoked-device",
            metadata: { count, device: detail.device.device, sessions: ids.slice(0, ENDED_IDS_MAX) }
        });
        await notifySessionsClosed({
            userId,
            count,
            reason: `Everything open on ${detail.device.device}.`
        });
    }
    if (count > 0) await retireEndedDevices(userId);
    return { count, endedCurrent: ids.includes(currentSessionId) };
}

/** Ended sessions take their sealed-chat devices and key requests with them (`device-handover.ts`). */
async function retireEndedDevices(userId: string): Promise<void> {
    await import("@/lib/chat/e2ee/device-handover")
        .then((handover) => handover.sessionsEnded(userId))
        .catch(() => undefined);
}

/** End one of the caller's own sessions. */
export async function revokeUserSession(userId: string, sessionId: string): Promise<void> {
    const result = await prisma.session.deleteMany({ where: { id: sessionId, userId } });
    if (result.count > 0) {
        await recordAudit({
            actorId: userId,
            action: "account.session.revoked",
            targetType: "session",
            targetId: sessionId
        });
        await notifySessionsClosed({
            userId,
            count: result.count,
            reason: `${sessionName(sessionId)} was ended from your sessions list.`
        });
        await retireEndedDevices(userId);
    }
}

/** End every session except the caller's own. Returns how many were ended. */
export async function revokeOtherSessions(
    userId: string,
    currentSessionId: string
): Promise<number> {
    // Named before they go: the entry below is the only record of which ended.
    const others = await prisma.session.findMany({
        where: { userId, id: { not: currentSessionId } },
        select: { id: true },
        take: ENDED_IDS_MAX
    });
    const result = await prisma.session.deleteMany({
        where: { userId, id: { not: currentSessionId } }
    });
    // The extensions as well: each is this account signed in somewhere, and one
    // left behind would be the device the press was meant to reach.
    // And every CLI sign-in, which is this account signed in from a terminal.
    const count =
        result.count +
        (await revokeExtensionSessions(userId)) +
        (await revokeAllDeviceSessions(userId));
    if (count > 0) {
        await recordAudit({
            actorId: userId,
            action: "account.session.revoked-others",
            metadata: { count, sessions: others.map((row) => row.id) }
        });
        await notifySessionsClosed({
            userId,
            count,
            reason: "Everything signed in to your account except the device this was done from."
        });
        await retireEndedDevices(userId);
    }
    return count;
}

/**
 * The device an approval was given from, as the session it lets in will remember
 * it.
 *
 * Read from the answering session rather than from the request that carries it,
 * so it reads exactly as that session's own row does in the list beside it - and
 * scoped by the account, so an id from anywhere else names nothing rather than
 * naming somebody else's device. Nothing to say leaves both columns alone.
 */
async function approver(
    userId: string,
    bySessionId: string | undefined
): Promise<{ authorizedBySessionId?: string; authorizedByDevice?: string }> {
    if (!bySessionId) return {};
    const row = await prisma.session.findFirst({
        where: { id: bySessionId, userId },
        select: {
            userAgent: true,
            state: { select: { userAgent: true, userAgentBrands: true, userAgentPlatform: true } }
        }
    });
    if (!row) return {};
    return {
        authorizedBySessionId: bySessionId,
        authorizedByDevice: sessionDevice(row)
    };
}

/**
 * Approve or refuse a pending sign-in from an already-trusted session. A refusal
 * ends the waiting session immediately rather than leaving it parked, so a
 * rejected attempt holds nothing.
 *
 * Letting somebody in is the direction that needs proof, so it asks for the
 * quick-unlock PIN - an open dashboard someone walked up to should not be enough.
 * Refusing needs no PIN: it only ever closes a door.
 */
export async function decideLoginApproval(
    userId: string,
    sessionId: string,
    approve: boolean,
    pin?: string,
    /** The session giving the answer, recorded on the one it lets in. Omitted
     *  only by a caller that has no session of its own to name. */
    bySessionId?: string
): Promise<{ error?: string }> {
    const state = await prisma.sessionState.findFirst({
        where: { sessionId, userId, approval: "pending" },
        select: {
            sessionId: true,
            ip: true,
            country: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true,
            signInIncomplete: true
        }
    });
    if (!state) return { error: (await readerWords("accountSecurity"))("known.signInNotWaiting") };

    if (approve) {
        if (!(await verifyQuickPin(auth, userId, String(pin ?? "")))) {
            return { error: (await readerWords("accountSecurity"))("known.wrongPin") };
        }
        await prisma.sessionState.update({
            where: { sessionId },
            data: {
                approval: "approved",
                lastSeenAt: new Date(),
                // Who let it in, kept on the session rather than only in the log:
                // the list of what is signed in is where somebody notices a device
                // they do not recognize, and "and this one was let in by the
                // laptop I lost" is the answer they need in the same place.
                ...(await approver(userId, bySessionId))
            }
        });
        // The session only starts holding the account here, so this is where it
        // is announced - the alert raised when it was created said it was waiting.
        // One that still owes a factor is announced by the guard once it is through.
        if (!state.signInIncomplete) await notifySessionOpened({
            userId,
            sessionId,
            origin: describeOrigin(
                state.ip,
                state.country,
                state.userAgent,
                state.userAgentBrands,
                state.userAgentPlatform
            )
        });
    } else {
        await prisma.session.deleteMany({ where: { id: sessionId, userId } });
    }
    await recordAudit({
        actorId: userId,
        action: approve ? "account.signin.approved" : "account.signin.denied",
        targetType: "session",
        targetId: sessionId
    });
    return {};
}
