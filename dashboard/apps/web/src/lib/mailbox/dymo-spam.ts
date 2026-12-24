/**
 * Dymo API's spam verdict on the sender of newly arrived mail.
 *
 * An administrator switches it on in Polaris apps > Mail > Settings. It is off
 * by default because every answer is a paid request (the spam plugin needs
 * Dymo's paid plan), and everything here exists to keep that number small and
 * bounded whatever the mail does:
 *
 * - **Only live arrivals.** A message stored by a first sync, a re-sync after
 *   the server reissued uids, a window refill, an import (appended as read),
 *   or old mail moved into the inbox is never checked (`isLiveArrival`).
 * - **One request per sender per few days.** Both answers are written to the
 *   platform's reputation cache, in the database, so a restart does not ask
 *   again. A listed sender stands for 30 days; a clean one for 3, because Dymo
 *   lists a sender after the fact - an address it answered clean for on its
 *   first message was on file as fraud a day later, and 30 days of that clean
 *   answer let every message after it through. A sender Dymo refuses to answer about (400/404/422) is remembered as
 *   "no verdict" for the same 30 days, so a crafted address is asked once.
 * - **One request at a time per sender.** Concurrent arrivals from the same
 *   address share the one lookup in flight.
 * - **A daily cap**, counted in the database before the request is sent, after
 *   which nothing is asked until the next UTC day.
 * - **A breaker.** A refusal of the key, the plan or the rate, or a broken
 *   service, stops every check for a backoff and the cause is shown in
 *   settings. Nothing is retried: the next arrival after the backoff is the one
 *   request that finds out whether it is back.
 * - All of it sits behind `whileServing`, the one gate every Dymo request goes
 *   through, which adds the platform-wide pause and daily ceiling on top.
 *
 * Failing is always "no verdict": the message is delivered as the local filter
 * judged it.
 */

import { z } from "zod";
import type * as core from "@polaris/core";
import { checkEmailSpam } from "@/lib/integrations/dymo";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";
import { knownReputation, normalizeSubject, rememberReputation } from "@/lib/reputation";
import { ProviderPaused, providerPaused, takeServedLookup } from "@/lib/integrations/provider-pause";

/** Checks per UTC day for the whole instance, whoever's mail it is. */
export const SPAM_CHECK_DAILY_CAP = 1000;

/** How long a listed sender (or one Dymo would not answer about) stands. */
export const SPAM_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** How long a clean answer stands before the next message from the sender
 *  asks again. */
export const SPAM_CLEAN_TTL_MS = 3 * 24 * 60 * 60 * 1000;

/** A message the server says it received longer ago than this is not arriving:
 *  it was moved or restored into the folder. The server's own receipt time is
 *  read, not the Date header, which the sender writes. */
export const LIVE_ARRIVAL_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** How long after an import batch the account's arrivals are left unchecked. */
export const IMPORT_QUIET_MS = 30 * 60 * 1000;

/** Why the checks stopped, and for how long each one stops them. */
export type SpamCheckCause = "key" | "plan" | "busy" | "unavailable";

export const SPAM_CHECK_BACKOFF_MS: Readonly<Record<SpamCheckCause, number>> = {
    key: 24 * 60 * 60 * 1000,
    plan: 24 * 60 * 60 * 1000,
    busy: 60 * 60 * 1000,
    unavailable: 15 * 60 * 1000
};

/** The provider the cache files these answers under. Its own name, because the
 *  cache keeps one row per subject and provider: sharing "dymo" with the fraud
 *  check would have each lookup overwrite the other's row and both re-buy it. */
export const SPAM_CACHE_PROVIDER = "dymo-spam";

/** The reason a message filed by this check carries. */
export const DYMO_SPAM_REASON = "Dymo API lists this sender as spam";

/** The reason when Dymo holds the address as fraud, whether or not it also
 *  lists it as spam. */
export const DYMO_FRAUD_REASON = "Dymo API lists this sender as fraudulent";

const FLAGGED_REASONS = new Set([DYMO_SPAM_REASON, DYMO_FRAUD_REASON]);

const SETTING_KEY = "mail.dymoSpam";
const USAGE_KEY = "mail.dymoSpam.usage";
const BREAKER_KEY = "mail.dymoSpam.breaker";

/** A refusal of the one address asked about, not of the account. */
const REFUSED_SUBJECT = new Set([400, 404, 422]);

const settingsSchema = z.object({ enabled: z.boolean() }).strict();
export type DymoSpamSettings = z.infer<typeof settingsSchema>;

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export async function dymoSpamSettings(): Promise<DymoSpamSettings> {
    const raw = await getSetting(SETTING_KEY);
    if (!raw) return { enabled: false };
    try {
        const parsed = settingsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : { enabled: false };
    } catch {
        return { enabled: false };
    }
}

/** Save the switch. Saving also closes the breaker: the administrator changed
 *  something (bought the plan, fixed the key) and the next arrival may ask. */
export async function saveDymoSpamSettings(input: unknown): Promise<DymoSpamSettings> {
    const settings = settingsSchema.parse(input);
    await setSetting(SETTING_KEY, JSON.stringify(settings));
    await setSetting(BREAKER_KEY, null);
    return settings;
}

/* -------------------------------------------------------------------------- */
/* Which arrivals may be checked                                               */
/* -------------------------------------------------------------------------- */

/** When each account last imported, in memory: an import appends its messages
 *  as read too, which `isLiveArrival` already skips, so this is the second
 *  guard rather than the only one. */
const imports = new Map<string, number>();

export function markMailImport(accountId: string, now = Date.now()): void {
    imports.set(accountId, now);
}

export function importingNow(accountId: string, now = Date.now()): boolean {
    const at = imports.get(accountId);
    if (at === undefined) return false;
    if (now - at < IMPORT_QUIET_MS) return true;
    imports.delete(accountId);
    return false;
}

/**
 * Whether a stored message is mail arriving now, the only kind checked.
 *
 * `hadCursor` is false for a folder's first sync and for a re-sync after the
 * server reissued its uids - both store mail that arrived long ago. A message
 * already read arrived somewhere else first, or was imported (imports append as
 * read). One the server received days ago was moved here, not delivered.
 */
export function isLiveArrival(input: {
    readonly hadCursor: boolean;
    readonly seen: boolean;
    readonly receivedAt: Date | null;
    readonly importing: boolean;
    readonly now?: number;
}): boolean {
    if (!input.hadCursor || input.seen || input.importing) return false;
    if (!input.receivedAt || Number.isNaN(input.receivedAt.getTime())) return false;
    return (input.now ?? Date.now()) - input.receivedAt.getTime() <= LIVE_ARRIVAL_MAX_AGE_MS;
}

/**
 * Whether what this mailbox already knows about the sender rules the check
 * out: somebody it has written to, a sender it trusts, a sender whose mail was
 * marked Not junk before, or this very message having been taken out of Junk.
 * The person's own word comes first and costs no request.
 */
export function spamCheckSpares(known: core.SpamKnowledge, rescued: boolean): boolean {
    if (rescued || known.writtenTo || known.knownContact) return true;
    return known.reputation.some((entry) => entry.kind === "sender" && entry.goodCount > 0);
}

/* -------------------------------------------------------------------------- */
/* Usage and breaker                                                           */
/* -------------------------------------------------------------------------- */

interface Usage {
    readonly day: string;
    readonly today: number;
    readonly month: string;
    readonly thisMonth: number;
}

function readUsage(raw: string | null, now: number): Usage {
    const day = new Date(now).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    let parsed: Partial<Record<keyof Usage, unknown>> = {};
    try {
        parsed = (JSON.parse(raw ?? "{}") ?? {}) as typeof parsed;
    } catch {
        parsed = {};
    }
    const today = parsed.day === day && typeof parsed.today === "number" ? parsed.today : 0;
    const thisMonth =
        parsed.month === month && typeof parsed.thisMonth === "number" ? parsed.thisMonth : 0;
    return { day, today, month, thisMonth };
}

/** The most a counter write is attempted before giving up and not asking: each
 *  lost swap means somebody else counted, so this ends long before it. */
const MOST_SWAPS = 20;

/** Count one check against today and this month, or answer false when today's
 *  are gone. Counted before the request, in the database, so a crash or a
 *  restart loop cannot send more than the cap. */
async function reserveCheck(now = Date.now()): Promise<boolean> {
    for (let attempt = 0; attempt < MOST_SWAPS; attempt += 1) {
        const stored = await getSetting(USAGE_KEY);
        const usage = readUsage(stored, now);
        if (usage.today >= SPAM_CHECK_DAILY_CAP) return false;
        const next: Usage = { ...usage, today: usage.today + 1, thisMonth: usage.thisMonth + 1 };
        if (await swapSetting(USAGE_KEY, stored, JSON.stringify(next))) return true;
    }
    return false;
}

interface Breaker {
    readonly until: number;
    readonly cause: SpamCheckCause;
}

async function readBreaker(): Promise<Breaker | null> {
    const raw = await getSetting(BREAKER_KEY);
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<Breaker>;
        return typeof parsed.until === "number" &&
            typeof parsed.cause === "string" &&
            parsed.cause in SPAM_CHECK_BACKOFF_MS
            ? { until: parsed.until, cause: parsed.cause }
            : null;
    } catch {
        return null;
    }
}

async function openBreaker(cause: SpamCheckCause, now = Date.now()): Promise<void> {
    const until = now + SPAM_CHECK_BACKOFF_MS[cause];
    console.error(`polaris: mail spam check stopped (${cause}) until ${new Date(until).toISOString()}`);
    await setSetting(BREAKER_KEY, JSON.stringify({ until, cause } satisfies Breaker));
}

/** Let the next arrival ask again. */
export async function clearDymoSpamBreaker(): Promise<void> {
    await setSetting(BREAKER_KEY, null);
}

/** The HTTP status of a failure, from an axios error or a plain one carrying it. */
function statusOf(caught: unknown): number | undefined {
    if (!caught || typeof caught !== "object") return undefined;
    const failure = caught as { status?: unknown; response?: { status?: unknown } };
    const status = failure.response?.status ?? failure.status;
    return typeof status === "number" ? status : undefined;
}

/** What a failed request means for the next one. 403 is read as the plan: the
 *  key itself is refused with 401, and a plugin the plan does not include is
 *  the refusal this check is most likely to meet. */
export function causeForStatus(status: number | undefined): SpamCheckCause {
    if (status === 401) return "key";
    if (status === 402 || status === 403) return "plan";
    if (status === 429) return "busy";
    return "unavailable";
}

/* -------------------------------------------------------------------------- */
/* The check                                                                   */
/* -------------------------------------------------------------------------- */

/** Lookups in flight, by normalized address. */
const inFlight = new Map<string, Promise<string | null>>();

/** For the tests. */
export function resetDymoSpamState(): void {
    inFlight.clear();
    imports.clear();
}

/** What a remembered answer says: the reason a listed sender is filed under,
 *  "" for a clean one, or null for no verdict. */
function readKnown(known: { allow: boolean; reason: string | null }): string | null {
    if (known.reason && FLAGGED_REASONS.has(known.reason)) return known.reason;
    return known.allow ? "" : null;
}

/** Whether Dymo lists this sender as spam or fraud: true, false, or null for no
 *  verdict. */
export async function senderIsSpam(address: string): Promise<boolean | null> {
    const verdict = await senderVerdict(address);
    return verdict === null ? null : verdict !== "";
}

/**
 * Why Dymo lists this sender - spam or fraud, as the reason the message is
 * filed under - "" when it does not, or null for no verdict (switched off, not
 * set up, stopped, capped, or failed). Never throws.
 */
export async function senderVerdict(address: string): Promise<string | null> {
    try {
        const subject = normalizeSubject("email", address);
        if (!subject.includes("@")) return null;
        if (!(await dymoSpamSettings()).enabled) return null;

        // A clean answer is read under its own, shorter age; a listed one (or a
        // refusal to answer) under the long one.
        const fresh = await knownReputation("email", subject, SPAM_CACHE_PROVIDER, [], SPAM_CLEAN_TTL_MS);
        if (fresh) return readKnown(fresh);
        const kept = await knownReputation("email", subject, SPAM_CACHE_PROVIDER, [], SPAM_CACHE_TTL_MS);
        if (kept && !kept.allow) return readKnown(kept);

        const running = inFlight.get(subject);
        if (running) return await running;
        const ask = lookup(subject).finally(() => inFlight.delete(subject));
        inFlight.set(subject, ask);
        return await ask;
    } catch (caught) {
        console.error(caught);
        return null;
    }
}

/** The one request, behind every guard. */
async function lookup(subject: string): Promise<string | null> {
    const state = await getIntegrationState("dymo");
    if (!state?.enabled || !state.hasSecret) return null;
    const breaker = await readBreaker();
    if (breaker && breaker.until > Date.now()) return null;
    if (await providerPaused("dymo")) return null;
    const apiKey = await getIntegrationSecret("dymo");
    if (!apiKey) return null;
    // The per-minute share of the platform's Dymo budget, in memory, then the
    // daily cap, in the database.
    if (!(await takeServedLookup("dymo"))) return null;
    if (!(await reserveCheck())) return null;

    try {
        const { spam, fraud } = await checkEmailSpam(apiKey, subject);
        if (spam === null && !fraud) {
            // An answer without the plugin: the plan does not include it. Not
            // remembered against the sender - nothing was said about them.
            await openBreaker("plan");
            return null;
        }
        const reason = fraud ? DYMO_FRAUD_REASON : spam ? DYMO_SPAM_REASON : null;
        await rememberReputation("email", subject, SPAM_CACHE_PROVIDER, { allow: reason === null, reason });
        return reason ?? "";
    } catch (caught) {
        // Paused by the platform-wide gate: nothing was sent.
        if (caught instanceof ProviderPaused) return null;
        const status = statusOf(caught);
        if (status !== undefined && REFUSED_SUBJECT.has(status)) {
            // Refused for this address alone. Written down as "no verdict" so the
            // next message from it does not ask again.
            await rememberReputation("email", subject, SPAM_CACHE_PROVIDER, {
                allow: false,
                reason: null
            });
            return null;
        }
        await openBreaker(causeForStatus(status));
        return null;
    }
}

/* -------------------------------------------------------------------------- */
/* Settings screen                                                             */
/* -------------------------------------------------------------------------- */

export interface DymoSpamOverview {
    readonly enabled: boolean;
    /** Dymo API is switched on with a key in Integrations. */
    readonly configured: boolean;
    readonly cap: number;
    readonly today: number;
    readonly thisMonth: number;
    /** Stopped by a refusal, with when the next arrival may ask (ms). */
    readonly stopped: { readonly cause: SpamCheckCause; readonly until: number } | null;
}

export async function dymoSpamOverview(now = Date.now()): Promise<DymoSpamOverview> {
    const [settings, state, usageRaw, breaker] = await Promise.all([
        dymoSpamSettings(),
        getIntegrationState("dymo"),
        getSetting(USAGE_KEY),
        readBreaker()
    ]);
    const usage = readUsage(usageRaw, now);
    return {
        enabled: settings.enabled,
        configured: Boolean(state?.enabled && state.hasSecret),
        cap: SPAM_CHECK_DAILY_CAP,
        today: usage.today,
        thisMonth: usage.thisMonth,
        stopped: breaker && breaker.until > now ? breaker : null
    };
}
