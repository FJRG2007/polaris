/**
 * The session risk and trust engine: the I/O around the rules in
 * `@polaris/core` session-risk.
 *
 * Three moments:
 *
 * - `openSessionRisk`, once, when the session guard first sees a new session:
 *   dates the device, scores the sign-in and sets what the session is allowed
 *   (its length, whether a remembered device stands, how long a step-up lasts).
 * - `judgeSessionRisk`, on every request the guard serves: the hard signals
 *   that end a session as stolen, and the cheap bookkeeping behind them. One
 *   row read with the session's own state, and a write only when something
 *   moved.
 * - `reportSessionRisk`, from the browser's own proof call: the device key's
 *   answer, a new rotor generation, and the soft signals only a page can see.
 *
 * Soft signals never end a session (`decideSessionRisk`). The ones the sign-in
 * itself showed set how long it lasts; the ones noticed while it is in use only
 * shorten its step-up window and the remembered-device pass. Both stay inside
 * the security profile's ceilings.
 *
 * Every function here is security-only bookkeeping, and none throws into the
 * request that called it: a check that could not be made is a session judged
 * as before, never one refused for it.
 */

import { cookies } from "next/headers";
import { locate } from "@/lib/ip-location";
import { prisma, Prisma } from "@polaris/db";
import { TRUST_DEVICE_COOKIE_NAMES, currentTrustedDevice } from "@polaris/auth";
import {
    ceilingFromUseSignals,
    concurrentUse,
    decideSessionRisk,
    deviceTrustState,
    fingerprintDrift,
    followAddress,
    lifetimeRiskLevel,
    FINGERPRINT_PARTS,
    platformBreach,
    proofVerdict,
    riskReason,
    policyCeiling,
    riskSessionPolicy,
    rotorVerdict,
    sameAddressBlock,
    securityProfileForSession,
    SESSION_RISK_SIGNALS,
    shorterCeiling,
    tightenedCeiling,
    type AddressSighting,
    type DeviceHistory,
    type DeviceTrustState,
    type FingerprintPart,
    type SessionPolicyReason,
    type SessionRiskBreach,
    type SessionRiskReason,
    type SessionRiskSignal
} from "@polaris/core";
import { keyedHash } from "./keys";
import * as recognition from "@/lib/device-sessions/device-recognition";
import { recordAudit } from "@/lib/audit-service";
import { securityProfileOf } from "@/lib/security-profile";
import { newDeviceMinutesFor } from "@/lib/session-limits";
import { requestFromTrustedDevice } from "@/lib/device-trust";
import { requestDeviceMarks } from "@/lib/device-sessions/device-key";
import { readDbscValue, requestDbscCookie, requestRotor } from "./cookies";

/** The row as the guard reads it beside the session's state. */
export type SessionRiskRow = Prisma.SessionRiskGetPayload<object>;

const reasonCodes = new Set<string>(SESSION_RISK_SIGNALS);

/** The stored reasons, read defensively: a row is data, never trusted shape. */
export function storedReasons(value: unknown): SessionRiskReason[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const { code, weight } = entry as { code?: unknown; weight?: unknown };
        return typeof code === "string" && reasonCodes.has(code) && typeof weight === "number"
            ? [{ code: code as SessionRiskSignal, weight }]
            : [];
    });
}

function storedTrail(value: unknown): AddressSighting[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        const { ip, at } = (entry ?? {}) as { ip?: unknown; at?: unknown };
        return typeof ip === "string" && typeof at === "number" ? [{ ip, at }] : [];
    });
}

function storedStrings(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];
}

/** The mark a session's device is dated by: its browser, else its computer. */
export function deviceMarkOf(
    marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined
) {
    return marks?.browserMark ?? marks?.machineMark ?? null;
}

/**
 * Every mark a device presents: its browser's and its computer's. A device is
 * known when any of them is, so a browser mark that is new (a cookie jar the
 * desktop app or a browser did not keep) never hides a computer the account
 * has used for months, and the computer's mark is recorded beside it.
 */
export function deviceMarksOf(
    marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined
): string[] {
    return [...new Set([marks?.browserMark, marks?.machineMark])].filter(
        (mark): mark is string => typeof mark === "string" && mark !== ""
    );
}

/** One history out of the records of the marks one device presents. */
function mergedHistory(rows: readonly DeviceHistory[]): DeviceHistory {
    return rows.reduce((merged, row) => ({
        firstSeenAt: row.firstSeenAt < merged.firstSeenAt ? row.firstSeenAt : merged.firstSeenAt,
        sessions: Math.max(merged.sessions, row.sessions),
        flaggedAt:
            row.flaggedAt && (!merged.flaggedAt || row.flaggedAt > merged.flaggedAt)
                ? row.flaggedAt
                : merged.flaggedAt
    }));
}

async function accountLimit(userId: string): Promise<number> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { sessionMaxMinutes: true }
    });
    return row?.sessionMaxMinutes ?? 0;
}

/**
 * What the policy allows for this set of signals. Only ever tightens a ceiling
 * already set: a signal that clears later does not lengthen a session that a
 * signal shortened. The length answers only to what was known at the sign-in
 * (`lifetimeRiskLevel`); signals noticed in use shorten the step-up window and
 * the remembered-device pass. The default length sets no absolute ceiling, so a session nothing
 * shortened keeps the rolling expiry it always had.
 */
async function decide(input: {
    userId: string;
    reasons: SessionRiskReason[];
    privateMode: boolean;
    device: DeviceTrustState;
    previousCeiling: number | null;
    /** How old the session is: a ceiling tightened mid-session never ends it on the spot. */
    ageMinutes: number;
}) {
    const [profile, limit] = await Promise.all([
        securityProfileOf(input.userId),
        accountLimit(input.userId)
    ]);
    const decision = decideSessionRisk(null, input.reasons);
    const signals = {
        profile,
        accountMaxMinutes: limit,
        privateMode: input.privateMode,
        device: input.device
    };
    const strict = riskSessionPolicy({ ...signals, level: decision.level });
    const lifetime = riskSessionPolicy({ ...signals, level: lifetimeRiskLevel(input.reasons) });
    const ceiling = tightenedCeiling(
        policyCeiling(lifetime),
        input.previousCeiling,
        input.ageMinutes
    );
    const policy = {
        ...strict,
        sessionMinutes: lifetime.sessionMinutes,
        reasons: orderReasons([...strict.reasons], lifetime.reasons[0])
    };
    return { decision, policy, ceiling: ceiling > 0 ? ceiling : null };
}

/** The remembered-device pass this browser holds for the account, if any. */
async function heldPass(userId: string) {
    let held: string | undefined;
    try {
        const jar = await cookies();
        held = TRUST_DEVICE_COOKIE_NAMES.map((name) => jar.get(name)?.value).find(Boolean);
    } catch {
        return null;
    }
    const identifier = currentTrustedDevice(held, userId);
    if (!identifier) return null;
    return prisma.verification.findFirst({
        where: { identifier, value: userId, expiresAt: { gt: new Date() } },
        select: { id: true, identifier: true, createdAt: true, expiresAt: true }
    });
}

/**
 * Hold this browser's remembered-device pass to the policy: spent when the
 * policy offers no remembering and the pass was granted by this sign-in, and
 * otherwise cut to the policy's duration. A pass older than the session is a
 * device the account remembered before and is left to its own rules.
 */
async function holdPassToPolicy(
    userId: string,
    since: Date,
    rememberMs: number
): Promise<"spent" | "shortened" | null> {
    const pass = await heldPass(userId);
    if (!pass) return null;
    if (rememberMs <= 0) {
        if (pass.createdAt.getTime() < since.getTime() - 60_000) return null;
        await prisma.$transaction([
            prisma.verification.deleteMany({ where: { id: pass.id } }),
            prisma.trustedDevice.deleteMany({ where: { identifier: pass.identifier, userId } })
        ]);
        return "spent";
    }
    const until = new Date(pass.createdAt.getTime() + rememberMs);
    if (until >= pass.expiresAt) return null;
    await prisma.verification.updateMany({ where: { id: pass.id }, data: { expiresAt: until } });
    return "shortened";
}

/**
 * What the account knows of a device: its own record, or - for a device used
 * before the engine kept one - the sessions that already carry its mark, so an
 * existing install does not read every browser as new on its first sign-in.
 */
async function deviceHistory(
    userId: string,
    sessionId: string | null,
    marks: readonly string[]
): Promise<DeviceHistory | null> {
    if (marks.length === 0) return null;
    const own = await prisma.riskDevice.findMany({
        where: { userId, mark: { in: [...marks] } },
        select: { firstSeenAt: true, sessions: true, flaggedAt: true }
    });
    if (own.length > 0) return mergedHistory(own);
    const where = {
        userId,
        ...(sessionId ? { sessionId: { not: sessionId } } : {}),
        OR: [{ browserMark: { in: [...marks] } }, { machineMark: { in: [...marks] } }]
    };
    const [first, sessions] = await Promise.all([
        prisma.sessionState.findFirst({
            where,
            orderBy: { createdAt: "asc" },
            select: { createdAt: true }
        }),
        prisma.sessionState.count({ where })
    ]);
    return first ? { firstSeenAt: first.createdAt, sessions, flaggedAt: null } : null;
}

/**
 * A flag lifted by a passkey sign-in on the flagged device. The flag is there
 * because a copy of a session was suspected; a passkey cannot be copied with a
 * cookie, so whoever just used one on this device is the account's owner, and
 * every sign-in on it being held to a day was the owner signed out daily.
 */
async function liftDeviceFlag(
    userId: string,
    sessionId: string,
    marks: readonly string[],
    history: DeviceHistory
): Promise<DeviceHistory> {
    await prisma.riskDevice.updateMany({
        where: { userId, mark: { in: [...marks] }, flaggedAt: { not: null } },
        data: { flaggedAt: null, flaggedReason: null }
    });
    await recordAudit({
        actorId: userId,
        action: "account.session.device-cleared",
        targetType: "session",
        targetId: sessionId,
        metadata: { via: "passkey", flaggedAt: history.flaggedAt?.toISOString() ?? null }
    });
    return { ...history, flaggedAt: null };
}

/** Pure: whether a sign-in's country differs from the account's previous one. */
export function countryJump(
    previous: string | null | undefined,
    now: string | null | undefined
): boolean {
    return Boolean(previous && now && previous !== now);
}

/**
 * The first look at a new session. Never throws.
 */
export async function openSessionRisk(input: {
    userId: string;
    sessionId: string;
    sessionCreatedAt: Date;
    marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined;
    platform: string | null;
    country: string | null;
    /**
     * Whether this sign-in dates its device. False for a sign-in a new-device
     * rule is still holding (lib/session-limits): retrying must not be what
     * makes a device known. Defaults to true, which is every sign-in before.
     */
    recordDevice?: boolean;
    /** How the sign-in proved the account (`SessionState.signInMethod`). */
    signInMethod?: string | null;
}): Promise<void> {
    try {
        const now = new Date();
        const marks = deviceMarksOf(input.marks);
        const found = await deviceHistory(input.userId, input.sessionId, marks);
        const history =
            found?.flaggedAt && input.signInMethod === "passkey"
                ? await liftDeviceFlag(input.userId, input.sessionId, marks, found)
                : found;
        const remembered = history ? await requestFromTrustedDevice(input.userId) : false;
        // A browser that sends no mark cannot be dated: it reads as new.
        const device = deviceTrustState(history, now, remembered);
        if (input.recordDevice !== false) {
            for (const mark of marks) {
                await prisma.riskDevice.upsert({
                    where: { userId_mark: { userId: input.userId, mark } },
                    create: {
                        userId: input.userId,
                        mark,
                        sessions: (history?.sessions ?? 0) + 1,
                        firstSeenAt: history?.firstSeenAt ?? now
                    },
                    update: { sessions: { increment: 1 }, lastSeenAt: now }
                });
            }
        }
        const previous = await prisma.sessionState.findFirst({
            where: {
                userId: input.userId,
                sessionId: { not: input.sessionId },
                country: { not: null }
            },
            orderBy: { createdAt: "desc" },
            select: { country: true }
        });
        const reasons: SessionRiskReason[] = [];
        if (device === "new") reasons.push(riskReason("new-device"));
        if (device === "flagged") reasons.push(riskReason("flagged-device"));
        if (countryJump(previous?.country, input.country)) reasons.push(riskReason("geo-jump"));
        const { decision, policy, ceiling } = await decide({
            userId: input.userId,
            reasons,
            privateMode: false,
            device,
            previousCeiling: null,
            ageMinutes: 0
        });
        await prisma.sessionRisk.upsert({
            where: { sessionId: input.sessionId },
            create: {
                sessionId: input.sessionId,
                userId: input.userId,
                issuedPlatform: input.platform,
                score: decision.score,
                level: decision.level,
                reasons: decision.reasons as unknown as Prisma.InputJsonValue,
                deviceState: device,
                ceilingMinutes: ceiling,
                stepUpFactor: policy.stepUpFactor,
                policyReasons: policy.reasons as unknown as Prisma.InputJsonValue
            },
            update: {}
        });
        const pass = await holdPassToPolicy(
            input.userId,
            input.sessionCreatedAt,
            policy.rememberMs
        );
        await recordAudit({
            actorId: input.userId,
            action: "account.session.risk",
            targetType: "session",
            targetId: input.sessionId,
            metadata: {
                score: decision.score,
                level: decision.level,
                reasons: decision.reasons.map((reason) => reason.code),
                device,
                sessionMinutes: ceiling ?? 0,
                policy: policy.reasons,
                rememberedPass: pass
            }
        });
    } catch (error) {
        console.error("polaris: session risk not opened:", error);
    }
}

export interface RiskVerdict {
    readonly breach: SessionRiskBreach;
    /** What was compared, for the audit entry. */
    readonly detail: Record<string, string | number | null>;
}

/** What the guard does with a session the engine judged: end it, refuse this
 *  one request and keep the session (`"stale"`), or serve it. */
export type RiskJudgment = RiskVerdict | "stale" | null;

/**
 * A bound session whose browser no longer has its key, rotating cookie or
 * DBSC cookie: the key was wiped (a browser that clears storage it has not seen
 * used for a week, site data cleared, a private window closed), the client did
 * not keep the cookie across a navigation, or a copy of the cookie is being
 * used where the key never was. Nothing tells these apart, so this never ends
 * the session and never asks for the second step again (BUG-0387): it raises
 * the score and unbinds the session so the client enrolls again. A copied
 * cookie that presents no rotor or key is therefore served until a wrong key
 * or a reused rotor gives it away. Says whether the session was unbound
 * ("unbound"), or nothing changed because another call got there first or the
 * write failed ("unchanged"). Never throws.
 */
export async function deviceKeyLost(
    risk: SessionRiskRow,
    via: "device-key" | "dbsc" | "rotor",
    detail: Record<string, string | null>,
    sessionCreatedAt: Date
): Promise<"unbound" | "unchanged"> {
    try {
        // The rotor keeps what it issued, the newest generation it saw and when,
        // and only notes the loss: an older value stays spent, the previous one
        // keeps the rotation's grace from the loss (a tab's request in flight),
        // and the next proof hands out a generation never issued before.
        const unbind: Prisma.SessionRiskUpdateManyMutationInput =
            via === "dbsc"
                ? { dbscId: null, dbscKey: Prisma.DbNull, dbscOverdueSince: null }
                : via === "rotor"
                  ? { rotorLostAt: new Date() }
                  : { keyId: null, pendingKeyId: null, provenAt: null, proofOverdueSince: null };
        const reasons = storedReasons(risk.reasons);
        const { rememberMs: _rememberMs, ...columns } = reasons.some(
            (reason) => reason.code === "device-key-lost"
        )
            ? { rememberMs: 0 }
            : await rescored(
                  risk,
                  [...reasons, riskReason("device-key-lost")],
                  risk.privateMode === true,
                  sessionCreatedAt
              );
        // Only the binding that was read: two calls racing unbind once.
        const where: Prisma.SessionRiskWhereInput =
            via === "dbsc"
                ? { sessionId: risk.sessionId, dbscId: risk.dbscId }
                : via === "rotor"
                  ? { sessionId: risk.sessionId, rotorSeen: risk.rotorSeen, rotorLostAt: null }
                  : { sessionId: risk.sessionId, keyId: risk.keyId };
        const { count } = await prisma.sessionRisk.updateMany({
            where,
            data: { ...unbind, ...(columns as Prisma.SessionRiskUpdateManyMutationInput) }
        });
        if (count === 0) return "unchanged";
        await recordAudit({
            actorId: risk.userId,
            action: "account.session.reconfirm",
            targetType: "session",
            targetId: risk.sessionId,
            metadata: { reasons: ["device-key-lost"], via, asked: false, ...detail }
        });
        return "unbound";
    } catch (error) {
        console.error("polaris: lost device key not handled:", error);
        return "unchanged";
    }
}

/**
 * The hard signals, on a request the guard is serving. Returns the breach that
 * ends the session, or null. Bookkeeping writes are made here; the revocation
 * itself is the guard's. Never throws.
 */
export async function judgeSessionRisk(input: {
    sessionId: string;
    sessionCreatedAt: Date;
    risk: SessionRiskRow | null | undefined;
    ip: string | null;
    platform: string | null;
    /** The account's "keep a session to the browser and system it was opened in". */
    bindClient: boolean;
}): Promise<RiskJudgment> {
    const risk = input.risk;
    if (!risk) return null;
    try {
        const now = new Date();
        // (b) The hinted system.
        if (input.bindClient && platformBreach(risk.issuedPlatform, input.platform)) {
            return {
                breach: "platform",
                detail: { issued: risk.issuedPlatform, now: input.platform }
            };
        }
        // (a) The rotating token.
        const { generation: presented, sent: rotorSent } = await requestRotor(input.sessionId);
        const rotor = rotorVerdict(
            {
                issued: risk.rotorIssued,
                seen: risk.rotorSeen,
                seenAt: risk.rotorSeenAt,
                lostAt: risk.rotorLostAt
            },
            presented,
            now
        );
        if (rotor === "stale") return "stale";
        if (rotor === "reuse") {
            return {
                breach: "token-reuse",
                detail: { presented, newest: risk.rotorSeen, issued: risk.rotorIssued }
            };
        }
        if (!rotorSent && risk.rotorSeen > 0 && !risk.rotorLostAt) {
            await deviceKeyLost(risk, "rotor", { presented: "no-rotor" }, input.sessionCreatedAt);
            return null;
        }
        const data: Prisma.SessionRiskUpdateInput = {};
        if (rotor === "advance" && presented !== null) {
            data.rotorSeen = presented;
            data.rotorSeenAt = now;
            data.rotorLostAt = null;
        }
        // (c) The device key, and DBSC where the browser registered it.
        const proof = proofVerdict({
            bound: risk.keyId !== null,
            provenAt: risk.provenAt,
            overdueSince: risk.proofOverdueSince,
            now
        });
        if (proof === "lapsed") {
            await deviceKeyLost(
                risk,
                "device-key",
                { provenAt: risk.provenAt?.toISOString() ?? null },
                input.sessionCreatedAt
            );
            return null;
        }
        if (proof === "start-overdue") data.proofOverdueSince = now;
        if (risk.dbscId) {
            const held = readDbscValue(
                input.sessionId,
                risk.dbscId,
                await requestDbscCookie(),
                now.getTime()
            );
            if (held === "valid" && risk.dbscOverdueSince) data.dbscOverdueSince = null;
            if (held === "missing") {
                const dbsc = proofVerdict({
                    bound: true,
                    provenAt: null,
                    overdueSince: risk.dbscOverdueSince,
                    now
                });
                if (dbsc === "lapsed") {
                    await deviceKeyLost(
                        risk,
                        "dbsc",
                        { presented: "no-cookie" },
                        input.sessionCreatedAt
                    );
                    return null;
                }
                if (dbsc === "start-overdue") data.dbscOverdueSince = now;
            }
        }
        // Soft: a move to another network, and two places at once. A rotor that
        // is absent is not one: a request already in flight when the first
        // generation was handed out, or a cookie left by another account on the
        // same browser, reads the same (a real loss is `deviceKeyLost`, above).
        const soft: SessionRiskSignal[] = [];
        let trail = storedTrail(risk.addressTrail);
        // A request presenting the newest token is the one browser, however
        // many addresses its carrier moves it between.
        const oneFamily = rotor === "ok" || rotor === "advance";
        if (input.ip) {
            const next = followAddress(trail, input.ip, now.getTime());
            if (
                next.length !== trail.length ||
                next.some((entry, index) => entry.ip !== trail[index]?.ip)
            ) {
                data.addressTrail = next as unknown as Prisma.InputJsonValue;
                const last = trail[trail.length - 1]?.ip;
                const moved = last !== undefined && last !== input.ip;
                if (moved && !(await sameNetwork(last as string, input.ip)))
                    soft.push("network-jump");
                if (!oneFamily && concurrentUse(await byNetwork(next), now.getTime()))
                    soft.push("concurrent-use");
                trail = next;
            }
        }
        const stored = storedReasons(risk.reasons);
        const reasons = await withoutFalseSignals(stored, trail, oneFamily);
        const corrected = reasons.length < stored.length;
        const added = soft.filter((code) => !reasons.some((reason) => reason.code === code));
        const overCut = ceilingFromUseSignals(storedStrings(risk.policyReasons)[0], reasons);
        if (added.length > 0 || overCut || corrected) {
            const { rememberMs: _rememberMs, ...columns } = await rescored(
                risk,
                [...reasons, ...added.map((code) => riskReason(code))],
                risk.privateMode === true,
                input.sessionCreatedAt,
                corrected
            );
            Object.assign(data, columns);
        }
        if (Object.keys(data).length > 0) {
            await prisma.sessionRisk.updateMany({
                where: { sessionId: input.sessionId },
                data: data as Prisma.SessionRiskUpdateManyMutationInput
            });
        }
        return null;
    } catch (error) {
        console.error("polaris: session risk not judged:", error);
        return null;
    }
}

/**
 * The stored ceiling, or, where signals noticed in use had set it, the one the
 * sign-in itself earned. Measured from the sign-in, and never shorter than the
 * stored one.
 */
async function signInCeiling(risk: SessionRiskRow, sessionCreatedAt: Date): Promise<number | null> {
    const reasons = storedReasons(risk.reasons);
    if (!ceilingFromUseSignals(storedStrings(risk.policyReasons)[0], reasons))
        return risk.ceilingMinutes;
    const device = (risk.deviceState ?? "known") as DeviceTrustState;
    const [profile, limit, newDeviceMinutes] = await Promise.all([
        securityProfileOf(risk.userId),
        accountLimit(risk.userId),
        device === "new" || device === "flagged" ? newDeviceMinutesFor(risk.userId) : null
    ]);
    const policy = riskSessionPolicy({
        profile: securityProfileForSession(profile, sessionCreatedAt),
        accountMaxMinutes: limit,
        privateMode: risk.privateMode === true,
        device,
        level: lifetimeRiskLevel(reasons)
    });
    const minutes = shorterCeiling(policyCeiling(policy), newDeviceMinutes);
    return minutes > 0 ? Math.max(minutes, risk.ceilingMinutes ?? 0) : null;
}

/** The ceiling the guard holds a session to. Never throws: one that cannot be read binds nothing. */
export async function standingCeiling(
    risk: SessionRiskRow,
    sessionCreatedAt: Date
): Promise<number | null> {
    try {
        return await signInCeiling(risk, sessionCreatedAt);
    } catch (error) {
        console.error("polaris: session ceiling not worked out:", error);
        return null;
    }
}

/** Answers for address pairs already compared, so a session that did change
 *  networks costs no lookup on each later request. Bounded. */
const comparedNetworks = new Map<string, boolean>();
const COMPARED_MAX = 5_000;

export function resetComparedNetworksForTests(): void {
    comparedNetworks.clear();
}

/** Whether a move between two addresses stayed with one network operator. */
async function sameNetwork(left: string, right: string): Promise<boolean> {
    if (left === right || sameAddressBlock(left, right)) return true;
    const key = `${left} ${right}`;
    const known = comparedNetworks.get(key);
    if (known !== undefined) return known;
    try {
        const [from, to] = await Promise.all([locate(left), locate(right)]);
        // An operator nobody named is asked about again, not remembered.
        if (!from.network || !to.network) return false;
        const same = from.network === to.network;
        if (comparedNetworks.size >= COMPARED_MAX) comparedNetworks.clear();
        comparedNetworks.set(key, same);
        return same;
    } catch {
        return false;
    }
}

/** The trail with each address written as the first one seen on its network, and
 *  moves inside one network folded away. */
async function byNetwork(trail: readonly AddressSighting[]): Promise<AddressSighting[]> {
    const networks: string[] = [];
    const out: AddressSighting[] = [];
    for (const entry of trail) {
        let network: string | undefined;
        for (const candidate of networks) {
            if (await sameNetwork(candidate, entry.ip)) {
                network = candidate;
                break;
            }
        }
        if (network === undefined) networks.push((network = entry.ip));
        const last = out[out.length - 1];
        if (last?.ip === network) out[out.length - 1] = { ip: network, at: entry.at };
        else out.push({ ip: network, at: entry.at });
    }
    return out;
}

/**
 * A stored session's reasons without the ones that were never evidence: a
 * missing rotor, a "move" the address trail shows stayed with one network, and
 * "two places at once" where the rotating token shows one token family - a copy
 * of it is caught by the rotor itself (`token-reuse`).
 */
async function withoutFalseSignals(
    stored: SessionRiskReason[],
    trail: readonly AddressSighting[],
    oneFamily: boolean
): Promise<SessionRiskReason[]> {
    const has = (code: SessionRiskSignal) => stored.some((reason) => reason.code === code);
    const dropped = new Set<SessionRiskSignal>(["rotor-missing"]);
    if (oneFamily) dropped.add("concurrent-use");
    const moved = trail.some((entry, index) => index > 0 && trail[index - 1]?.ip !== entry.ip);
    if (moved && (has("network-jump") || has("concurrent-use"))) {
        if ((await byNetwork(trail)).length === 1) {
            dropped.add("network-jump");
            dropped.add("concurrent-use");
        }
    }
    return stored.filter((reason) => !dropped.has(reason.code));
}

/**
 * Re-score every stored session still carrying a signal that was no evidence, so
 * one that never makes another request is corrected too. Pages through the rows;
 * running it again changes nothing.
 */
export async function rescoreStoredSessions(): Promise<{ corrected: number }> {
    const suspect: SessionRiskSignal[] = ["rotor-missing", "network-jump", "concurrent-use"];
    let corrected = 0;
    let after: string | undefined;
    for (;;) {
        const rows = await prisma.sessionRisk.findMany({
            where: {
                OR: suspect.map((code) => ({ reasons: { array_contains: [{ code }] } })),
                ...(after ? { sessionId: { gt: after } } : {})
            },
            orderBy: { sessionId: "asc" },
            take: 200
        });
        for (const risk of rows) {
            const stored = storedReasons(risk.reasons);
            const reasons = await withoutFalseSignals(
                stored,
                storedTrail(risk.addressTrail),
                risk.rotorSeen > 0 && !risk.rotorLostAt
            );
            if (reasons.length === stored.length) continue;
            const session = await prisma.session.findUnique({
                where: { id: risk.sessionId },
                select: { createdAt: true }
            });
            if (!session) continue;
            const { rememberMs: _rememberMs, ...columns } = await rescored(
                risk,
                reasons,
                risk.privateMode === true,
                session.createdAt,
                true
            );
            // Only the row that was read: one judged meanwhile corrected itself.
            const { count } = await prisma.sessionRisk.updateMany({
                where: { sessionId: risk.sessionId, score: risk.score },
                data: columns as Prisma.SessionRiskUpdateManyMutationInput
            });
            corrected += count;
        }
        after = rows[rows.length - 1]?.sessionId;
        if (rows.length < 200) return { corrected };
    }
}

/** The columns a new set of soft signals rewrites. Only tightens, unless
 *  `corrected` says a signal was taken back: then what it had tightened goes too. */
async function rescored(
    risk: SessionRiskRow,
    reasons: SessionRiskReason[],
    privateMode: boolean,
    sessionCreatedAt: Date,
    corrected = false
) {
    const device = (risk.deviceState ?? "known") as DeviceTrustState;
    const { decision, policy, ceiling } = await decide({
        userId: risk.userId,
        reasons,
        privateMode,
        device,
        previousCeiling: await signInCeiling(risk, sessionCreatedAt),
        ageMinutes: (Date.now() - sessionCreatedAt.getTime()) / 60_000
    });
    const stepUpFactor = corrected
        ? policy.stepUpFactor
        : Math.min(risk.stepUpFactor ?? 1, policy.stepUpFactor);
    const policyReasons = corrected
        ? [...policy.reasons]
        : [...new Set([...storedStrings(risk.policyReasons), ...policy.reasons])];
    return {
        reasons: decision.reasons as unknown as Prisma.InputJsonValue,
        score: decision.score,
        level: decision.level,
        ceilingMinutes: ceiling,
        stepUpFactor,
        policyReasons: orderReasons(
            policyReasons,
            policy.reasons[0]
        ) as unknown as Prisma.InputJsonValue,
        rememberMs: policy.rememberMs
    };
}

function orderReasons(reasons: string[], first: string | undefined): string[] {
    return first
        ? [first, ...reasons.filter((reason) => reason !== first && reason !== "default")]
        : reasons;
}

/** What the browser's proof call reports, already validated by the route. */
export interface RiskReport {
    readonly privateMode: boolean | null;
    readonly fingerprint: Partial<Record<FingerprintPart, string>>;
    /** Hardware digests for recognizing the device (`device-recognition`). */
    readonly recognition?: recognition.RecognitionVector;
    readonly extensionAttested: boolean;
}

function storedVector(value: unknown): recognition.RecognitionVector {
    if (!value || typeof value !== "object") return {};
    const out: recognition.RecognitionVector = {};
    for (const part of recognition.RECOGNITION_PARTS) {
        const entry = (value as Record<string, unknown>)[part];
        if (typeof entry === "string") out[part] = entry;
    }
    return out;
}

/**
 * How much this session's hardware looks like another device the account has
 * used, and which: a confidence for the sessions screen and the risk view, never
 * a decision - anyone running script can make a browser report any parts. The
 * vector is kept on the device's own register so later sessions compare to it.
 */
async function recognizeHardware(
    userId: string,
    sessionId: string,
    vector: recognition.RecognitionVector
) {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: { browserMark: true, machineMark: true }
    });
    const own = [state?.browserMark, state?.machineMark].filter((mark): mark is string => !!mark);
    const others = await prisma.riskDevice.findMany({
        where: {
            userId,
            recognition: { not: Prisma.DbNull },
            ...(own.length > 0 ? { mark: { notIn: own } } : {})
        },
        orderBy: { lastSeenAt: "desc" },
        take: 200,
        select: { mark: true, recognition: true }
    });
    const best = recognition.bestRecognition(
        vector,
        others.map((row) => ({ mark: row.mark, vector: storedVector(row.recognition) }))
    );
    if (own.length > 0) {
        await prisma.riskDevice.updateMany({
            where: { userId, mark: { in: own } },
            data: { recognition: vector as Prisma.InputJsonObject }
        });
    }
    return {
        recognition: vector as Prisma.InputJsonObject,
        recognitionScore: best?.confidence ?? 0,
        recognizedMark:
            best && best.confidence >= recognition.RECOGNIZED_AT ? best.candidate.mark : null
    };
}

/**
 * The soft signals a page reported. A private window shortens the session to a
 * day and spends a remembered-device pass this sign-in granted. Never throws.
 */
export async function applyRiskReport(
    sessionId: string,
    sessionCreatedAt: Date,
    report: RiskReport
): Promise<void> {
    try {
        const risk = await prisma.sessionRisk.findUnique({ where: { sessionId } });
        if (!risk) return;
        const hashed: Partial<Record<FingerprintPart, string>> = {};
        for (const part of FINGERPRINT_PARTS) {
            const value = report.fingerprint[part];
            if (value)
                hashed[part] = keyedHash(
                    "fingerprint",
                    `${risk.userId}\u0000${part}\u0000${value}`
                );
        }
        const issued = (risk.fingerprint ?? null) as Partial<
            Record<FingerprintPart, string>
        > | null;
        const moved = fingerprintDrift(issued, hashed);
        const hardware: recognition.RecognitionVector = {};
        for (const part of recognition.RECOGNITION_PARTS) {
            const value = report.recognition?.[part];
            if (value)
                hardware[part] = keyedHash(
                    "fingerprint",
                    `${risk.userId}\u0000recognition\u0000${part}\u0000${value}`
                );
        }
        const recognized =
            Object.keys(hardware).length > 0
                ? await recognizeHardware(risk.userId, sessionId, hardware).catch(
                      (error: unknown) => {
                          console.error("polaris: device recognition not recorded:", error);
                          return {};
                      }
                  )
                : {};
        const reasons = storedReasons(risk.reasons).filter(
            (reason) => reason.code !== "extension-attested"
        );
        const add = (code: SessionRiskSignal, parts?: number) => {
            if (!reasons.some((reason) => reason.code === code))
                reasons.push(riskReason(code, parts));
        };
        const privateMode = risk.privateMode === true || report.privateMode === true;
        if (privateMode) add("private-mode");
        if (moved > 0) add("fingerprint-drift", moved);
        if (report.extensionAttested) reasons.push(riskReason("extension-attested"));
        const next = await rescored(risk, reasons, privateMode, sessionCreatedAt);
        const { rememberMs, ...columns } = next;
        await prisma.sessionRisk.update({
            where: { sessionId },
            data: {
                ...columns,
                ...recognized,
                privateMode: report.privateMode === null ? risk.privateMode : privateMode,
                ...(issued ? {} : Object.keys(hashed).length > 0 ? { fingerprint: hashed } : {}),
                ...(report.extensionAttested ? { extensionAt: new Date() } : {})
            }
        });
        await holdPassToPolicy(risk.userId, sessionCreatedAt, rememberMs);
    } catch (error) {
        console.error("polaris: session risk report not applied:", error);
    }
}

/** What Account > Security and the sign-in screen's popover show. */
export interface SessionRiskStatus {
    readonly deviceState: DeviceTrustState | null;
    readonly sessionMinutes: number | null;
    readonly policyReasons: SessionPolicyReason[];
    readonly score: number;
    readonly level: string;
    readonly reasons: SessionRiskSignal[];
    readonly privateMode: boolean | null;
    readonly deviceKeyBound: boolean;
    readonly dbscBound: boolean;
}

export function riskStatusOf(risk: SessionRiskRow | null): SessionRiskStatus {
    return {
        deviceState: (risk?.deviceState as DeviceTrustState | null | undefined) ?? null,
        sessionMinutes: risk?.ceilingMinutes ?? null,
        policyReasons: storedStrings(risk?.policyReasons) as SessionPolicyReason[],
        score: risk?.score ?? 0,
        level: risk?.level ?? "low",
        reasons: storedReasons(risk?.reasons).map((reason) => reason.code),
        privateMode: risk?.privateMode ?? null,
        deviceKeyBound: Boolean(risk?.keyId),
        dbscBound: Boolean(risk?.dbscId)
    };
}

export async function sessionRiskStatus(sessionId: string): Promise<SessionRiskStatus> {
    const risk = await prisma.sessionRisk.findUnique({ where: { sessionId } }).catch(() => null);
    return riskStatusOf(risk);
}

/**
 * After the guard ended a session as stolen: the device it was opened on is
 * flagged (its next sign-in is held short and offered no remembering), and the
 * sessions this one let in go with it - a stolen session approving a device is
 * how a thief keeps a way in. Never throws.
 */
export async function afterStolenSession(input: {
    userId: string;
    sessionId: string;
    breach: SessionRiskBreach;
    mark: string | null;
}): Promise<string[]> {
    try {
        if (input.mark) {
            await prisma.riskDevice.upsert({
                where: { userId_mark: { userId: input.userId, mark: input.mark } },
                create: {
                    userId: input.userId,
                    mark: input.mark,
                    flaggedAt: new Date(),
                    flaggedReason: input.breach
                },
                update: { flaggedAt: new Date(), flaggedReason: input.breach }
            });
        }
        const family = await prisma.sessionState.findMany({
            where: { userId: input.userId, authorizedBySessionId: input.sessionId },
            select: { sessionId: true },
            take: 50
        });
        return family.map((row) => row.sessionId);
    } catch (error) {
        console.error("polaris: stolen session follow-up failed:", error);
        return [];
    }
}

/** Recent decisions for Account > Security: each with its reasons. */
export async function recentRiskDecisions(userId: string, take = 10) {
    const rows = await prisma.auditLog.findMany({
        where: {
            actorId: userId,
            action: {
                in: [
                    "account.session.risk",
                    "account.session.compromised",
                    "account.session.reconfirm"
                ]
            }
        },
        orderBy: { at: "desc" },
        take,
        select: { id: true, action: true, at: true, metadata: true }
    });
    return rows.map((row) => {
        let meta: Record<string, unknown> = {};
        try {
            const parsed: unknown = row.metadata ? JSON.parse(row.metadata) : null;
            if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
        } catch {
            meta = {};
        }
        return {
            id: row.id,
            kind:
                row.action === "account.session.compromised"
                    ? ("revoked" as const)
                    : row.action === "account.session.reconfirm"
                      ? ("asked" as const)
                      : ("signed-in" as const),
            at: row.at.toISOString(),
            breach: typeof meta.breach === "string" ? meta.breach : null,
            reasons: storedStrings(meta.reasons),
            policy: storedStrings(meta.policy),
            sessionMinutes: typeof meta.sessionMinutes === "number" ? meta.sessionMinutes : null,
            device: typeof meta.device === "string" ? meta.device : null
        };
    });
}

/**
 * This session's row, made now for a session opened before the engine existed.
 * Such a session is judged from here on but given nothing it did not have: no
 * ceiling, its remembered device untouched, and the system it is on now taken
 * as the one it was issued on.
 */
export async function ensureSessionRisk(input: {
    userId: string;
    sessionId: string;
    platform: string | null;
}): Promise<SessionRiskRow | null> {
    const found = await prisma.sessionRisk.findUnique({ where: { sessionId: input.sessionId } });
    if (found) return found.userId === input.userId ? found : null;
    try {
        return await prisma.sessionRisk.create({
            data: {
                sessionId: input.sessionId,
                userId: input.userId,
                issuedPlatform: input.platform,
                deviceState: "known"
            }
        });
    } catch {
        return prisma.sessionRisk.findUnique({ where: { sessionId: input.sessionId } });
    }
}

/**
 * A signed-in session, past every gate, showing the marks of the device it is
 * on: each one is recorded against the account, so the device is known at its
 * next sign-in. The first look (`openSessionRisk`) only sees what the session's
 * first request carried; a mark that arrived later, or one the account never
 * had recorded before the engine kept a register, is caught here.
 *
 * When the device turns out to be one the account knew before this session
 * started, the session stops being held to the new-device length: its ceiling
 * is set again from its own signals, exactly what a sign-in on that known
 * device would have been given. A device first seen with this session is still
 * new, and a flagged one is never lifted. Says whether the session was lifted.
 * Never throws.
 */
export async function noteDeviceMarks(input: {
    userId: string;
    sessionId: string;
    sessionCreatedAt: Date;
    marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined;
    risk: SessionRiskRow | null;
}): Promise<boolean> {
    try {
        const marks = deviceMarksOf(input.marks);
        if (marks.length === 0) return false;
        const now = new Date();
        const found = await prisma.riskDevice.findMany({
            where: { userId: input.userId, mark: { in: marks } },
            select: { mark: true, firstSeenAt: true, sessions: true, flaggedAt: true }
        });
        const history = found.length > 0 ? mergedHistory(found) : null;
        const firstSeenAt =
            history && history.firstSeenAt < input.sessionCreatedAt
                ? history.firstSeenAt
                : input.sessionCreatedAt;
        for (const mark of marks) {
            await prisma.riskDevice.upsert({
                where: { userId_mark: { userId: input.userId, mark } },
                create: {
                    userId: input.userId,
                    mark,
                    sessions: Math.max(history?.sessions ?? 0, 1),
                    firstSeenAt
                },
                update: { lastSeenAt: now }
            });
        }
        const risk = input.risk;
        const knownBefore =
            history !== null &&
            history.firstSeenAt < input.sessionCreatedAt &&
            deviceTrustState(history, now) !== "flagged";
        if (!risk || risk.deviceState !== "new" || !knownBefore) return false;
        const reasons = storedReasons(risk.reasons).filter(
            (reason) => reason.code !== "new-device"
        );
        const { decision, policy, ceiling } = await decide({
            userId: input.userId,
            reasons,
            privateMode: risk.privateMode === true,
            device: "known",
            previousCeiling: null,
            ageMinutes: (now.getTime() - input.sessionCreatedAt.getTime()) / 60_000
        });
        // Only the row as it was read: a racing request lifts it once.
        const { count } = await prisma.sessionRisk.updateMany({
            where: { sessionId: input.sessionId, deviceState: "new" },
            data: {
                deviceState: "known",
                score: decision.score,
                level: decision.level,
                reasons: decision.reasons as unknown as Prisma.InputJsonValue,
                ceilingMinutes: ceiling,
                stepUpFactor: Math.min(risk.stepUpFactor ?? 1, policy.stepUpFactor),
                policyReasons: policy.reasons as unknown as Prisma.InputJsonValue
            }
        });
        if (count === 0) return false;
        await recordAudit({
            actorId: input.userId,
            action: "account.session.risk",
            targetType: "session",
            targetId: input.sessionId,
            metadata: {
                score: decision.score,
                level: decision.level,
                reasons: decision.reasons.map((reason) => reason.code),
                device: "known",
                sessionMinutes: ceiling ?? 0,
                policy: policy.reasons,
                recognized: true
            }
        });
        return true;
    } catch (error) {
        console.error("polaris: device marks not recorded:", error);
        return false;
    }
}

/**
 * Whether the second-step screen may offer "remember this device" to the account
 * signing in: only on a browser the account already knows. A new or flagged one
 * is never offered it. Read before any session exists, from the browser's own
 * mark; false whenever it cannot be told.
 */
export async function rememberOffered(userId: string): Promise<boolean> {
    try {
        const marks = deviceMarksOf(await requestDeviceMarks(null));
        if (marks.length === 0) return false;
        const state = deviceTrustState(await deviceHistory(userId, null, marks), new Date());
        return state === "known" || state === "trusted";
    } catch {
        return false;
    }
}
