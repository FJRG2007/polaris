/**
 * The session risk and trust engine's rules, pure so each one can be stated and
 * checked on its own.
 *
 * Two kinds of signal, and they never mix:
 *
 * - Hard signals are proof that one session is in two places. Each is
 *   deterministic and ends the session on its own: an old generation of the
 *   rotating session token presented after a newer one was used, a hinted
 *   system that changed in a way no emulator produces, or a device key that
 *   answered wrongly on a session that had one. A key that is simply gone -
 *   storage cleared by the browser or by its owner, a private window closed -
 *   proves nothing either way, so it is a soft signal that asks for the second
 *   step again and then enrolls a new key; it never ends a session.
 * - Soft signals only raise a score. A private window, a new network, a drifted
 *   fingerprint, two places at once: each has an innocent reading, so none of
 *   them ends a session, and no sum of them does either. The score shortens
 *   how long a step-up lasts and how long a remembered device is honored. The
 *   session's own length answers only to what the sign-in showed
 *   (`lifetimeRiskLevel`), never to what is noticed while it is in use. All of
 *   it stays inside the security profile's ceilings - never looser than the
 *   profile.
 *
 * Every decision carries the codes that produced it, so a screen can say why.
 */

import { securityProfileRules, type ActiveSecurityProfile } from "./schemas/security-profile.js";

/** What ends a session as stolen. */
export const SESSION_RISK_BREACHES = ["token-reuse", "platform", "device-key"] as const;
export type SessionRiskBreach = (typeof SESSION_RISK_BREACHES)[number];

/** What only raises the score. `extension-attested` lowers it. */
export const SESSION_RISK_SIGNALS = [
    "private-mode",
    "new-device",
    "flagged-device",
    "geo-jump",
    "network-jump",
    "fingerprint-drift",
    "concurrent-use",
    // Retired: no longer raised, and dropped from a stored session when next judged.
    "rotor-missing",
    "device-key-lost",
    "extension-attested"
] as const;
export type SessionRiskSignal = (typeof SESSION_RISK_SIGNALS)[number];

export const SESSION_RISK_WEIGHTS: Record<SessionRiskSignal, number> = {
    "private-mode": 15,
    "new-device": 15,
    "flagged-device": 40,
    "geo-jump": 25,
    "network-jump": 10,
    "fingerprint-drift": 10,
    "concurrent-use": 30,
    "rotor-missing": 20,
    "device-key-lost": 20,
    "extension-attested": -15
};

/** The most fingerprint drift may add, however many parts moved. */
export const FINGERPRINT_DRIFT_CAP = 30;

export type SessionRiskLevel = "low" | "elevated" | "high";

export interface SessionRiskReason {
    readonly code: SessionRiskSignal;
    readonly weight: number;
}

/** A soft signal with its weight; drift is weighed per part that moved. */
export function riskReason(code: SessionRiskSignal, parts = 1): SessionRiskReason {
    const base = SESSION_RISK_WEIGHTS[code];
    const weight =
        code === "fingerprint-drift"
            ? Math.min(FINGERPRINT_DRIFT_CAP, base * Math.max(1, parts))
            : base;
    return { code, weight };
}

export function riskLevel(score: number): SessionRiskLevel {
    if (score >= 60) return "high";
    if (score >= 30) return "elevated";
    return "low";
}

/** The score of a set of soft signals, 0 to 100, and its level. */
export function scoreRisk(reasons: readonly SessionRiskReason[]): {
    score: number;
    level: SessionRiskLevel;
} {
    const seen = new Set<SessionRiskSignal>();
    let total = 0;
    for (const reason of reasons) {
        if (seen.has(reason.code)) continue;
        seen.add(reason.code);
        total += reason.weight;
    }
    const score = Math.max(0, Math.min(100, total));
    return { score, level: riskLevel(score) };
}

/**
 * The signals a sign-in itself is judged on. Every other one is noticed while
 * the session is in use - a new address, a browser update, two tabs racing a
 * cookie - and each stays on the session once seen.
 */
const SIGN_IN_SIGNALS: ReadonlySet<SessionRiskSignal> = new Set([
    "private-mode",
    "new-device",
    "flagged-device",
    "geo-jump"
]);

/**
 * The level that may set how long a session lasts. Only what was known at the
 * sign-in counts: everyday changes add up over a session's life, and letting
 * them cut its length signs out somebody who is using it. They still raise the
 * session's own level, which asks for the second step sooner.
 */
export function lifetimeRiskLevel(reasons: readonly SessionRiskReason[]): SessionRiskLevel {
    return scoreRisk(reasons.filter((reason) => SIGN_IN_SIGNALS.has(reason.code))).level;
}

/**
 * Whether a stored ceiling was set by a level that no longer counts towards a
 * session's length (`lifetimeRiskLevel`), so it has to be worked out again.
 */
export function ceilingFromUseSignals(
    binding: string | undefined,
    reasons: readonly SessionRiskReason[]
): boolean {
    const level = lifetimeRiskLevel(reasons);
    if (binding === "high-risk") return level !== "high";
    return binding === "elevated-risk" && level === "low";
}

export interface SessionRiskDecision {
    readonly revoke: boolean;
    readonly breach: SessionRiskBreach | null;
    readonly score: number;
    readonly level: SessionRiskLevel;
    readonly reasons: readonly SessionRiskReason[];
}

/**
 * The verdict. Only a hard signal revokes; soft signals at any score do not.
 */
export function decideSessionRisk(
    breach: SessionRiskBreach | null,
    reasons: readonly SessionRiskReason[]
): SessionRiskDecision {
    const { score, level } = scoreRisk(reasons);
    return {
        revoke: breach !== null,
        breach,
        score: breach ? 100 : score,
        level: breach ? "high" : level,
        reasons
    };
}

// ---------------------------------------------------------------------------
// (a) The rotating session token.

/**
 * How long the generation before the newest one used is still accepted: a
 * request already in flight when the browser took the new cookie carries the
 * old one, and two tabs rotating together leave one of them a step behind.
 */
export const ROTOR_GRACE_MS = 2 * 60_000;

/** How often the browser asks for a new generation. */
export const ROTOR_INTERVAL_MS = 10 * 60_000;

export interface RotorState {
    /** The newest generation the server handed out. 0 is none yet. */
    readonly issued: number;
    /** The newest generation a request has presented. */
    readonly seen: number;
    /** When `seen` was first presented. */
    readonly seenAt: Date | null;
    /** When a request last arrived without the rotor its browser had shown; null since. */
    readonly lostAt?: Date | null;
}

export type RotorVerdict =
    /** Nothing to compare: the session has no rotor yet. */
    | "none"
    /** The newest one, or the one before it inside the grace. */
    | "ok"
    /** A newer generation than any presented before: record it. */
    | "advance"
    /** The session has a rotor and the request carried none. Soft. */
    | "missing"
    /**
     * The generation just before the newest, after its grace. On a phone this
     * is a request that left before the rotation and stalled while the device
     * moved between networks, retried later with the headers it was built
     * with. It is refused, never served, but it does not end the session: a
     * copy holding it gets nothing, and the browser holding the newest goes on.
     */
    | "stale"
    /** An older generation after a newer one was used: two copies. Hard. */
    | "reuse";

/**
 * Whether a presented generation is the newest copy of the token.
 *
 * Reuse is only ever judged against a generation a request has actually
 * presented, never against one merely issued: a response whose cookie never
 * reached the browser leaves it holding the previous one, and that browser is
 * still the only copy.
 */
export function rotorVerdict(state: RotorState, presented: number | null, now: Date): RotorVerdict {
    if (state.issued === 0) return "none";
    if (presented === null) return "missing";
    // Newer than anything issued: not a copy of this one (a restored database), so no proof of two.
    if (presented > state.issued) return "missing";
    if (presented > state.seen) return "advance";
    if (presented === state.seen) return "ok";
    // The previous generation is given the grace a rotation gives it, counted
    // from the rotation or from a loss, whichever came last: a tab's request in
    // flight across either is the owner's, never a copy.
    const since = Math.max(state.seenAt?.getTime() ?? 0, state.lostAt?.getTime() ?? 0);
    if (presented === state.seen - 1)
        return since > 0 && now.getTime() - since <= ROTOR_GRACE_MS ? "ok" : "stale";
    return "reuse";
}

/** The shortest time between two generations, however many tabs ask. */
export const ROTOR_MIN_GAP_MS = ROTOR_INTERVAL_MS / 2;

/**
 * Whether a proof call may hand out a new generation, or must hand out the
 * newest one again. A new one only once the newest has been presented, and not
 * sooner than `ROTOR_MIN_GAP_MS` after: tabs proving together all take the same
 * generation, so no response can land late and put an older one back in the jar.
 */
export function rotorShouldAdvance(state: RotorState, now: Date): boolean {
    if (state.issued === 0) return true;
    if (state.issued > state.seen) return false;
    return !state.seenAt || now.getTime() - state.seenAt.getTime() >= ROTOR_MIN_GAP_MS;
}

// ---------------------------------------------------------------------------
// (b) The system the session was issued on.

const DESKTOP = new Set(["windows", "macos", "linux", "chrome os", "chromeos"]);
const MOBILE = new Set(["android", "ios"]);

/** A `sec-ch-ua-platform` value as compared: unquoted, lower case, or null. */
export function normalizePlatform(value: string | null | undefined): string | null {
    const said = value?.trim().replace(/^"|"$/g, "").trim().toLowerCase();
    if (!said || said === "unknown") return null;
    return said === "chromeos" ? "chrome os" : said;
}

/**
 * Whether the client-hinted system moved in a way only a second device explains.
 *
 * Compared hint to hint (never the raw user-agent, which says whatever it is
 * told to), and two moves are excused because a real browser makes them with
 * nothing stolen: a computer emulating a phone in its developer tools, and an
 * Android phone asking for the desktop site, which can then name Linux.
 */
export function platformBreach(
    issued: string | null | undefined,
    now: string | null | undefined
): boolean {
    const was = normalizePlatform(issued);
    const is = normalizePlatform(now);
    if (!was || !is || was === is) return false;
    if (DESKTOP.has(was) && MOBILE.has(is)) return false;
    if ((was === "android" && is === "linux") || (was === "linux" && is === "android"))
        return false;
    return DESKTOP.has(was) || MOBILE.has(was) ? DESKTOP.has(is) || MOBILE.has(is) : false;
}

// ---------------------------------------------------------------------------
// (c) The device key.

/** How long one proof stands. The browser proves again well inside it. */
export const PROOF_TTL_MS = 30 * 60_000;

/** How long a bound session may keep making requests with no standing proof. */
export const PROOF_OVERDUE_MS = 15 * 60_000;

export type ProofVerdict = "ok" | "start-overdue" | "overdue" | "lapsed";

/**
 * Whether a session bound to a device key is still being proven by it.
 *
 * A request alone cannot carry the proof, so this measures the absence of one:
 * a page that holds the key proves it on load and every few minutes, and a copy
 * of the cookie used anywhere else never can. A session that comes back after a
 * night asleep starts overdue and proves within seconds, so only an absence that
 * outlasts `PROOF_OVERDUE_MS` of continued use has lapsed. A lapse is never a
 * breach: the key may simply be gone, so it asks for the second step again.
 */
export function proofVerdict(input: {
    readonly bound: boolean;
    readonly provenAt: Date | null;
    readonly overdueSince: Date | null;
    readonly now: Date;
}): ProofVerdict {
    if (!input.bound) return "ok";
    const now = input.now.getTime();
    if (input.provenAt && now - input.provenAt.getTime() <= PROOF_TTL_MS) return "ok";
    if (!input.overdueSince) return "start-overdue";
    return now - input.overdueSince.getTime() > PROOF_OVERDUE_MS ? "lapsed" : "overdue";
}

// ---------------------------------------------------------------------------
// Soft signals.

/** Fingerprint parts the browser reports. Each is hashed with a server key. */
export const FINGERPRINT_PARTS = [
    "canvas",
    "webgl",
    "fonts",
    "screen",
    "timezone",
    "hints"
] as const;
export type FingerprintPart = (typeof FINGERPRINT_PARTS)[number];

/** How many parts present on both sides differ. */
export function fingerprintDrift(
    was: Partial<Record<FingerprintPart, string>> | null | undefined,
    now: Partial<Record<FingerprintPart, string>>
): number {
    if (!was) return 0;
    let moved = 0;
    for (const part of FINGERPRINT_PARTS) {
        const before = was[part];
        const after = now[part];
        if (before && after && before !== after) moved += 1;
    }
    return moved;
}

/** How close together two addresses must be used for one session to be in two places. */
export const CONCURRENT_WINDOW_MS = 2 * 60_000;

export interface AddressSighting {
    readonly ip: string;
    readonly at: number;
}

/**
 * The last few address changes a session made, newest last, with `ip` added: a
 * request from the address it is already on refreshes that entry (written at
 * most every 30 seconds), and a change is appended.
 */
export function followAddress(
    trail: readonly AddressSighting[],
    ip: string,
    now: number
): AddressSighting[] {
    const last = trail[trail.length - 1];
    if (last && last.ip === ip) {
        return now - last.at < 30_000 ? [...trail] : [...trail.slice(0, -1), { ip, at: now }];
    }
    return [...trail, { ip, at: now }].slice(-6);
}

/**
 * Whether the session is being used from two addresses at once: it went from
 * one to another and back again inside the window. A single move is a person
 * changing networks; flipping back and forth is two people.
 */
export function concurrentUse(trail: readonly AddressSighting[], now: number): boolean {
    const recent = trail.filter((entry) => now - entry.at <= CONCURRENT_WINDOW_MS);
    return new Set(recent.map((entry) => entry.ip)).size >= 2 && recent.length >= 3;
}

/** The leading block of an address: /16 for IPv4, /32 for IPv6. */
function addressBlock(ip: string): string | null {
    const v4 = /^(?:::ffff:)?(\d{1,3}\.\d{1,3})\.\d{1,3}\.\d{1,3}$/i.exec(ip);
    if (v4) return v4[1] as string;
    if (!ip.includes(":")) return null;
    const head = (ip.split("::")[0] as string).split(":").filter(Boolean);
    return [head[0] ?? "0", head[1] ?? "0"]
        .map((group) => parseInt(group, 16).toString(16))
        .join(":");
}

/**
 * Whether two addresses sit in one allocation. A carrier moves a phone between
 * addresses of its own block all day; that is not a move to another network.
 */
export function sameAddressBlock(left: string, right: string): boolean {
    const block = addressBlock(left);
    return block !== null && block === addressBlock(right);
}

// ---------------------------------------------------------------------------
// Device trust.

export const DEVICE_TRUST_STATES = ["new", "known", "trusted", "flagged"] as const;
export type DeviceTrustState = (typeof DEVICE_TRUST_STATES)[number];

/** How long a device stays flagged after a session on it was revoked. */
export const FLAG_MS = 30 * 24 * 60 * 60_000;

/** How long a device nobody signed in from is remembered before its record goes. */
export const DEVICE_FORGET_MS = 180 * 24 * 60 * 60_000;

/** How long and how often a device must have been used to become trusted. */
export const TRUSTED_AGE_MS = 14 * 24 * 60 * 60_000;
export const TRUSTED_SESSIONS = 3;

export interface DeviceHistory {
    readonly firstSeenAt: Date;
    readonly sessions: number;
    readonly flaggedAt: Date | null;
}

export function deviceTrustState(
    history: DeviceHistory | null,
    now: Date,
    rememberedPass = false
): DeviceTrustState {
    if (history?.flaggedAt && now.getTime() - history.flaggedAt.getTime() < FLAG_MS)
        return "flagged";
    if (!history) return "new";
    if (rememberedPass) return "trusted";
    const age = now.getTime() - history.firstSeenAt.getTime();
    return age >= TRUSTED_AGE_MS && history.sessions >= TRUSTED_SESSIONS ? "trusted" : "known";
}

// ---------------------------------------------------------------------------
// The adaptive policy.

const MINUTE = 60_000;
export const RISK_SESSION_MINUTES = 30 * 24 * 60;
export const PRIVATE_SESSION_MINUTES = 24 * 60;
export const NEW_DEVICE_SESSION_MINUTES = 7 * 24 * 60;
export const ELEVATED_SESSION_MINUTES = 7 * 24 * 60;
export const REMEMBER_MS = 30 * 24 * 60 * MINUTE;
export const ELEVATED_REMEMBER_MS = 7 * 24 * 60 * MINUTE;

/** Why a session got the length it did, the binding one first. */
export const SESSION_POLICY_REASONS = [
    "default",
    "private-mode",
    "new-device",
    "flagged-device",
    "elevated-risk",
    "high-risk",
    "profile",
    "account-limit"
] as const;
export type SessionPolicyReason = (typeof SESSION_POLICY_REASONS)[number];

export interface SessionPolicyInput {
    readonly profile: ActiveSecurityProfile | null;
    /** The account's own session limit in minutes, 0 for none. */
    readonly accountMaxMinutes: number;
    readonly privateMode: boolean;
    readonly device: DeviceTrustState;
    readonly level: SessionRiskLevel;
}

export interface SessionPolicy {
    readonly sessionMinutes: number;
    /** Whether "remember this device" may be offered or honored. */
    readonly remember: boolean;
    /** How long a remembered device is honored, 0 when it is not. */
    readonly rememberMs: number;
    /** What a step-up's freshness is multiplied by: 1, or less. */
    readonly stepUpFactor: number;
    /** Every reason that shortened something, the one that set the length first. */
    readonly reasons: readonly SessionPolicyReason[];
}

/**
 * What this sign-in is allowed. Each rule can only shorten: the result is the
 * minimum over the default, every signal, the account's own limit and the
 * profile's ceilings, so it is never looser than the profile.
 */
export function riskSessionPolicy(input: SessionPolicyInput): SessionPolicy {
    const limits: { minutes: number; reason: SessionPolicyReason }[] = [
        { minutes: RISK_SESSION_MINUTES, reason: "default" }
    ];
    let rememberMs = REMEMBER_MS;
    let stepUpFactor = 1;
    const noRemember = () => (rememberMs = 0);
    if (input.privateMode) {
        limits.push({ minutes: PRIVATE_SESSION_MINUTES, reason: "private-mode" });
        noRemember();
    }
    if (input.device === "new") {
        limits.push({ minutes: NEW_DEVICE_SESSION_MINUTES, reason: "new-device" });
        noRemember();
    }
    if (input.device === "flagged") {
        limits.push({ minutes: PRIVATE_SESSION_MINUTES, reason: "flagged-device" });
        noRemember();
        stepUpFactor = Math.min(stepUpFactor, 0.5);
    }
    if (input.level === "elevated") {
        limits.push({ minutes: ELEVATED_SESSION_MINUTES, reason: "elevated-risk" });
        rememberMs = Math.min(rememberMs, ELEVATED_REMEMBER_MS);
        stepUpFactor = Math.min(stepUpFactor, 0.5);
    }
    if (input.level === "high") {
        limits.push({ minutes: PRIVATE_SESSION_MINUTES, reason: "high-risk" });
        noRemember();
        stepUpFactor = Math.min(stepUpFactor, 0.25);
    }
    if (input.accountMaxMinutes > 0)
        limits.push({ minutes: input.accountMaxMinutes, reason: "account-limit" });
    if (input.profile) {
        const rules = securityProfileRules(input.profile);
        if (rules.sessionMaxMinutes > 0)
            limits.push({ minutes: rules.sessionMaxMinutes, reason: "profile" });
        rememberMs = Math.min(rememberMs, rules.trustedDeviceMs);
    }
    // Stable: on a tie the earlier (more specific) reason names the length.
    const binding = limits.reduce((best, next) => (next.minutes < best.minutes ? next : best));
    const reasons = [
        binding.reason,
        ...limits
            .map((limit) => limit.reason)
            .filter((reason) => reason !== binding.reason && reason !== "default")
    ];
    return {
        sessionMinutes: binding.minutes,
        remember: rememberMs > 0,
        rememberMs,
        stepUpFactor,
        reasons: [...new Set(reasons)]
    };
}

/** A step-up window shortened by the session's risk; never longer than given. */
export function riskAdjustedWindowMs(windowMs: number, factor: number | null | undefined): number {
    const scale = typeof factor === "number" && factor > 0 && factor < 1 ? factor : 1;
    return Math.min(windowMs, Math.max(30_000, Math.round(windowMs * scale)));
}

/** The shorter of two ceilings in minutes, where 0 means none. */
export function shorterCeiling(a: number, b: number | null | undefined): number {
    const other = typeof b === "number" && b > 0 ? b : 0;
    if (a <= 0) return other;
    if (other <= 0) return a;
    return Math.min(a, other);
}

/** The absolute ceiling a policy sets: none when only the default binds. */
export function policyCeiling(policy: Pick<SessionPolicy, "sessionMinutes" | "reasons">): number {
    return policy.reasons[0] === "default" ? 0 : policy.sessionMinutes;
}

/**
 * The ceiling after a signal seen mid-session tightened it, where 0 means none.
 * A ceiling is measured from the sign-in, so one cut below the session's age
 * would end it on the spot; a tightening instead leaves it at least the shorter
 * of the new limit and `PRIVATE_SESSION_MINUTES` from now, and never lengthens
 * a ceiling it already had.
 */
export function tightenedCeiling(
    limitMinutes: number,
    previous: number | null | undefined,
    ageMinutes: number
): number {
    const before = typeof previous === "number" && previous > 0 ? previous : 0;
    const next = shorterCeiling(limitMinutes, before);
    if (next <= 0 || (before > 0 && next >= before)) return next;
    const floor = Math.ceil(Math.max(0, ageMinutes)) + Math.min(next, PRIVATE_SESSION_MINUTES);
    if (next >= floor) return next;
    return before > 0 ? Math.min(before, floor) : floor;
}
