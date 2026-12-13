/**
 * The one guard in front of every lookup by email, username or handle.
 *
 * Any field where something typed names an account is an oracle: ask it about
 * enough addresses and it tells you which ones have an account here. This module
 * is what makes asking expensive, and it is the only place that decides how
 * expensive - every lookup goes through `guardedLookup`, none keeps its own
 * counter.
 *
 * - **Limits** per account and per client address, as sliding windows (the
 *   weighted two-bucket counter: the previous window's count, scaled by how
 *   much of it still overlaps, plus this one's), so a burst at a window edge
 *   cannot double the allowance.
 * - **Sweep detection** (`lookup-sweep.ts`) over what each caller asked recently
 *   and whether it found anybody. A suspect caller is slowed; a sweep is
 *   blocked for a while, written to the audit log, and every administrator is
 *   told - once per block.
 * - **Constant shape.** A lookup that names one account (a resolve) takes at
 *   least the same time whether it found somebody or not, and a refusal reads
 *   the same whatever was asked: it is about the caller, never about the term.
 *
 * Counters live in the database (`RateLimitCounter`, swept by the existing
 * job), so a restart does not reset a limit or lift a block. The history the
 * patterns are read from lives in memory, bounded, and holds normalized terms
 * only for its ten-minute window: it is evidence of a sweep, not a log of who
 * was looked for.
 */

import { clientIp } from "@/lib/request-context";
import { prisma, VISIBLE_USER } from "@polaris/db";
import {
    assessLookups,
    suspectDelayMs,
    SWEEP_WINDOW_MS,
    type LookupRecord,
    type SweepAssessment
} from "@/lib/people/lookup-sweep";

/** Where a lookup came from, for the audit entry. Not part of any key: a sweep
 *  spread over five fields is still one sweep. */
export type LookupScope =
    | "picker"
    | "mention"
    | "invite"
    | "transfer"
    | "share"
    | "resolve"
    | "friend"
    | "team"
    | "vault"
    | "vpn"
    | "games";

export interface LookupCaller {
    readonly id: string;
    /** Administrators read the whole directory already: they are still counted
     *  and held to the limits, never blocked or reported. */
    readonly isAdmin?: boolean;
}

export interface LookupRequest {
    readonly scope: LookupScope;
    /** The normalized term. */
    readonly term: string;
    /** A lookup that names one account (as opposed to a list of suggestions):
     *  its answer is padded to a constant time. */
    readonly exact?: boolean;
}

/** Thrown when a caller has asked too often. Says nothing about the term. */
export class LookupThrottled extends Error {
    constructor(readonly retryAfterMs: number) {
        super("lookup throttled");
        this.name = "LookupThrottled";
    }
}

/** The limits. Typing with a debounce makes a lookup every few hundred
 *  milliseconds at most and stops; a script does not stop. An address is
 *  shared by everybody behind one office or VPN, so its ceiling is ten
 *  accounts' worth: it stops a script spread over many accounts, not a team. */
export const LOOKUP_LIMITS = {
    account: [
        { limit: 60, windowMs: 60_000 },
        { limit: 600, windowMs: 60 * 60_000 }
    ],
    ip: [
        { limit: 600, windowMs: 60_000 },
        { limit: 6000, windowMs: 60 * 60_000 }
    ]
} as const;

/** How long a sweep is blocked: the first time, and again within a day. */
export const BLOCK_MS = 15 * 60_000;
export const REPEAT_BLOCK_MS = 60 * 60_000;
const STRIKE_WINDOW_MS = 24 * 60 * 60_000;

/** The least time an exact lookup takes, found or not. Above what the slowest
 *  hit costs, so the two cannot be told apart by the clock. */
export const EXACT_FLOOR_MS = 300;

/** How many accounts behind one address have to look suspect on their own
 *  before the address's sweep blocks it: many people typing behind one office
 *  or VPN address add up to a sweep without any of them being one. A blocked
 *  address refuses only the accounts on it that look suspect themselves, so
 *  the colleagues of whoever swept it keep their people fields. */
export const ADDRESS_SUSPECT_CALLERS = 2;

/** Bounds on the in-memory history. */
const HISTORY_PER_KEY = 200;
const HISTORY_KEYS = 5000;

const history = new Map<string, LookupRecord[]>();

/** The pieces a test replaces: the clock and the wait. */
export const lookupClock = {
    now: (): number => Date.now(),
    sleep: (ms: number): Promise<void> =>
        ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))
};

/** Forget every remembered lookup. For tests. */
export function resetLookupHistory(): void {
    history.clear();
}

function remember(key: string, record: LookupRecord): LookupRecord[] {
    const now = record.at;
    const kept = (history.get(key) ?? []).filter((entry) => now - entry.at <= SWEEP_WINDOW_MS);
    kept.push(record);
    if (kept.length > HISTORY_PER_KEY) kept.splice(0, kept.length - HISTORY_PER_KEY);
    // Re-inserted so the map's order is least recently used first.
    history.delete(key);
    history.set(key, kept);
    while (history.size > HISTORY_KEYS) {
        const oldest = history.keys().next().value;
        if (oldest === undefined) break;
        history.delete(oldest);
    }
    return kept;
}

function recall(key: string): LookupRecord[] {
    return history.get(key) ?? [];
}

/** How many of the callers in a shared history look suspect or worse on their own. */
function suspectCallers(records: readonly LookupRecord[], now: number): number {
    const byCaller = new Map<string, LookupRecord[]>();
    for (const record of records) {
        const key = record.by ?? "";
        const own = byCaller.get(key);
        if (own) own.push(record);
        else byCaller.set(key, [record]);
    }
    let suspects = 0;
    for (const own of byCaller.values()) {
        if (assessLookups(own, now).level !== "normal") suspects += 1;
    }
    return suspects;
}

interface SlidingRule {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
}

const bucketKey = (rule: SlidingRule, bucket: number) => `${rule.key}:${rule.windowMs}:${bucket}`;

/**
 * How long until `cost` more requests fit under a sliding window: 0 when they
 * fit now. The previous bucket's weight falls linearly across the current one,
 * so the wait is when it has fallen far enough - in this bucket, or once the
 * current one has become the previous.
 */
export function slidingWaitMs(
    previous: number,
    current: number,
    rule: Pick<SlidingRule, "limit" | "windowMs">,
    cost: number,
    now: number
): number {
    const { limit, windowMs } = rule;
    if (cost > limit) return 2 * windowMs;
    const start = Math.floor(now / windowMs) * windowMs;
    const elapsed = now - start;
    const room = limit - current - cost;
    if (previous * (1 - elapsed / windowMs) <= room) return 0;
    if (room >= 0) return Math.ceil((windowMs * (previous - room)) / previous - elapsed);
    const spare = limit - cost;
    const later = current <= spare ? 0 : (windowMs * (current - spare)) / current;
    return Math.ceil(windowMs - elapsed + later);
}

/**
 * How long the caller has to wait before `cost` more lookups fit under every
 * rule: 0 when they fit now. Reads only, so a refused lookup is charged to no
 * window. Fails open on a storage error, like the rest of the rate limiting: a
 * database hiccup must not lock everybody out of every people field. The
 * in-memory sweep detection still applies when it does.
 */
async function slidingWait(rules: readonly SlidingRule[], cost: number): Promise<number> {
    const now = lookupClock.now();
    const keys = rules.flatMap((rule) => {
        const bucket = Math.floor(now / rule.windowMs);
        return [bucketKey(rule, bucket), bucketKey(rule, bucket - 1)];
    });
    try {
        const rows = await prisma.rateLimitCounter.findMany({
            where: { key: { in: keys } },
            select: { key: true, count: true }
        });
        const count = (name: string) => rows.find((row) => row.key === name)?.count ?? 0;
        return rules.reduce((longest, rule) => {
            const bucket = Math.floor(now / rule.windowMs);
            const wait = slidingWaitMs(
                count(bucketKey(rule, bucket - 1)),
                count(bucketKey(rule, bucket)),
                rule,
                cost,
                now
            );
            return Math.max(longest, wait);
        }, 0);
    } catch {
        return 0;
    }
}

/** Charge `cost` lookups to every rule's current bucket. */
async function charge(rules: readonly SlidingRule[], cost: number): Promise<void> {
    const now = lookupClock.now();
    await Promise.all(
        rules.map(async (rule) => {
            const bucket = Math.floor(now / rule.windowMs);
            const key = bucketKey(rule, bucket);
            const expiresAt = new Date((bucket + 2) * rule.windowMs);
            try {
                await prisma.rateLimitCounter.upsert({
                    where: { key },
                    create: {
                        key,
                        count: cost,
                        windowStart: new Date(bucket * rule.windowMs),
                        expiresAt
                    },
                    update: { count: { increment: cost } }
                });
            } catch {
                // Fails open, like the read.
            }
        })
    );
}

const blockKey = (subject: string) => `lookup:block:${subject}`;

/** Milliseconds a subject stays blocked, or 0. */
async function blockedFor(subjects: readonly string[]): Promise<number> {
    if (subjects.length === 0) return 0;
    try {
        const now = lookupClock.now();
        const rows = await prisma.rateLimitCounter.findMany({
            where: { key: { in: subjects.map(blockKey) }, expiresAt: { gt: new Date(now) } },
            select: { expiresAt: true }
        });
        return rows.reduce(
            (longest, row) => Math.max(longest, (row.expiresAt?.getTime() ?? now) - now),
            0
        );
    } catch {
        return 0;
    }
}

/** Block the subjects and say how long for. A second block of the same subject
 *  inside a day lasts longer than the first. */
async function block(subjects: readonly string[]): Promise<{ ms: number; repeat: boolean }> {
    const now = lookupClock.now();
    let longest = { ms: BLOCK_MS, repeat: false };
    const strikeKey = (subject: string) => `lookup:strikes:${subject}`;
    // Every subject's earlier strike in one read rather than one per subject.
    const strikes = await prisma.rateLimitCounter
        .findMany({
            where: { key: { in: subjects.map(strikeKey) } },
            select: { key: true, expiresAt: true }
        })
        .then((rows) => new Map(rows.map((row) => [row.key, row.expiresAt])))
        .catch(() => new Map<string, Date | null>());
    for (const subject of subjects) {
        let repeat = false;
        try {
            const key = strikeKey(subject);
            repeat = strikes.has(key) && (strikes.get(key)?.getTime() ?? 0) > now;
            await prisma.rateLimitCounter.upsert({
                where: { key },
                create: {
                    key,
                    count: 1,
                    windowStart: new Date(now),
                    expiresAt: new Date(now + STRIKE_WINDOW_MS)
                },
                update: { count: { increment: 1 }, expiresAt: new Date(now + STRIKE_WINDOW_MS) }
            });
            const ms = repeat ? REPEAT_BLOCK_MS : BLOCK_MS;
            const window = { count: 1, windowStart: new Date(now), expiresAt: new Date(now + ms) };
            await prisma.rateLimitCounter.upsert({
                where: { key: blockKey(subject) },
                create: { key: blockKey(subject), ...window },
                update: window
            });
        } catch {
            continue;
        }
        if (repeat) longest = { ms: REPEAT_BLOCK_MS, repeat: true };
    }
    return longest;
}

/** Write the audit entry and tell the administrators. Never throws: reporting a
 *  sweep is not worth failing the request over. No term is written - the
 *  entry says how the caller behaved, not who they looked for. */
async function report(
    accountId: string | null,
    scope: LookupScope,
    assessment: SweepAssessment,
    blocked: { ms: number; repeat: boolean }
): Promise<void> {
    try {
        // Loaded here rather than at the top: every people field imports this
        // module, and the audit and alert machinery is only needed on a sweep.
        const [{ recordAudit }, { notify }, { wordsFor }] = await Promise.all([
            import("@/lib/audit-service"),
            import("@/lib/notifications/dispatch"),
            import("@/lib/notifications/notice-words")
        ]);
        await recordAudit({
            actorId: accountId,
            action: "security.lookup_sweep",
            ...(accountId
                ? { targetType: "user", targetId: accountId }
                : { targetType: "address" }),
            metadata: {
                scope,
                distinctMisses: assessment.distinctMisses,
                sequentialPairs: assessment.sequentialPairs,
                missRatio: Math.round(assessment.missRatio * 100) / 100,
                lookups: assessment.total,
                blockedMinutes: Math.round(blocked.ms / 60_000),
                repeat: blocked.repeat
            }
        });
        const admins = await prisma.user.findMany({
            where: { isAdmin: true, ...VISIBLE_USER },
            select: { id: true },
            take: 200
        });
        const block = Math.floor(lookupClock.now() / BLOCK_MS);
        await Promise.allSettled(
            admins.map(async (admin) => {
                const t = await wordsFor(admin.id, "notices");
                return notify({
                    userId: admin.id,
                    event: "security.lookupSweep",
                    title: t("lookupSweep.title"),
                    body: t(accountId ? "lookupSweep.body" : "lookupSweep.addressBody", {
                        minutes: Math.round(blocked.ms / 60_000)
                    }),
                    audience: "admins",
                    href: accountId
                        ? `/admin/users/${encodeURIComponent(accountId)}`
                        : "/admin/activity",
                    dedupKey: `lookup-sweep:${accountId ?? "address"}:${block}`
                });
            })
        );
    } catch (error) {
        console.error("polaris: could not report a lookup sweep:", error);
    }
}

async function callerAddress(): Promise<string | undefined> {
    try {
        return await clientIp();
    } catch {
        // Background work has no request to read an address from.
        return undefined;
    }
}

/**
 * Run one lookup behind the guard.
 *
 * `run` does the reading; `isHit` says whether what it found named anybody.
 * Throws `LookupThrottled` when the caller is over a limit or blocked - before
 * `run` is called, so a refused lookup reads nothing.
 */
export async function guardedLookup<T>(
    caller: LookupCaller,
    request: LookupRequest,
    run: () => Promise<T>,
    isHit: (value: T) => boolean
): Promise<T> {
    return guardedBatch(
        caller,
        { scope: request.scope, terms: [request.term], exact: request.exact },
        run,
        (value) => (isHit(value) ? new Set([request.term]) : new Set())
    );
}

/**
 * Several identifiers looked up in one read - a list of addresses somebody
 * typed. Each term is charged against the limits and remembered on its own, so
 * a list of fifty guesses is fifty guesses, not one lookup. `hits` says which of
 * the (normalized) terms named somebody.
 */
export async function guardedBatch<T>(
    caller: LookupCaller,
    request: {
        readonly scope: LookupScope;
        readonly terms: readonly string[];
        readonly exact?: boolean;
    },
    run: () => Promise<T>,
    hits: (value: T) => ReadonlySet<string>
): Promise<T> {
    const terms = [...new Set(request.terms)];
    if (terms.length === 0) return run();
    const started = lookupClock.now();
    const ip = await callerAddress();
    const account = `acct:${caller.id}`;
    const subjects = [account, ...(ip ? [`ip:${ip}`] : [])];

    // How suspicious the caller already is decides how long it waits now, and
    // whether a block on its address applies to it.
    const before = assessLookups(recall(account), started);
    const answerable = before.level === "normal" ? [account] : subjects;
    const blocked = caller.isAdmin ? 0 : await blockedFor(answerable);
    if (blocked > 0) throw new LookupThrottled(blocked);

    const limits = [
        ...LOOKUP_LIMITS.account.map((rule) => ({ key: `lookup:rate:acct:${caller.id}`, ...rule })),
        ...(ip ? LOOKUP_LIMITS.ip.map((rule) => ({ key: `lookup:rate:ip:${ip}`, ...rule })) : [])
    ];
    const retryAfter = await slidingWait(limits, terms.length);
    if (retryAfter > 0) throw new LookupThrottled(retryAfter);
    await charge(limits, terms.length);

    const wait = caller.isAdmin ? 0 : suspectDelayMs(before);

    const value = await run();
    const found = hits(value);
    for (const term of terms) {
        const record: LookupRecord = { term, hit: found.has(term), at: started, by: caller.id };
        for (const subject of caller.isAdmin ? [account] : subjects) remember(subject, record);
    }
    const assessments = new Map(
        subjects.map((subject) => [subject, assessLookups(recall(subject), started)])
    );
    const sweeping = subjects.filter(
        (subject) =>
            assessments.get(subject)!.level === "sweep" &&
            (subject === account ||
                (assessments.get(account)!.level !== "normal" &&
                    suspectCallers(recall(subject), started) >= ADDRESS_SUSPECT_CALLERS))
    );

    const floor = request.exact ? EXACT_FLOOR_MS : 0;
    await lookupClock.sleep(Math.max(wait, floor - (lookupClock.now() - started)));

    if (sweeping.length > 0 && !caller.isAdmin) {
        const blockedNow = await block(sweeping);
        const own = assessments.get(account)!;
        if (own.level === "sweep") await report(caller.id, request.scope, own, blockedNow);
        else await report(null, request.scope, assessments.get(sweeping[0]!)!, blockedNow);
        throw new LookupThrottled(blockedNow.ms);
    }
    return value;
}

/** The sentence a field shows when it is throttled, in minutes rounded up. */
export function throttledMinutes(error: LookupThrottled): number {
    return Math.max(1, Math.ceil(error.retryAfterMs / 60_000));
}
