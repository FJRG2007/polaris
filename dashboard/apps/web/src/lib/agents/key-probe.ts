/**
 * Asking the providers, now and then, whether each stored key still works.
 *
 * Every enabled account is asked, on the same cadence: one with a model list
 * here, every other kind (plan sign-ins, subscription logins, cloud accounts,
 * providers with no key check) in `account-probe.ts`.
 *
 * A key was checked once, when it was pasted. Keys get revoked, rotated and
 * run dry after that, and the first sign used to be a turn failing over to
 * the next key. The probe asks the same read-only question the paste did -
 * the provider's model list, or the endpoint that describes the key - so it
 * costs nothing on any bill, and puts the answer on the key's row for the
 * keys table: a dot and when it was last asked.
 *
 * What it concludes is deliberately narrow:
 *
 * - Only a provider saying 401 or 403 makes a key "refused", and a refused
 *   key is cooled down on its row the way a refused call would cool it, so
 *   the router steps over it without spending a turn to learn that.
 * - A timeout, a 5xx, a 429, a moved endpoint or a provider Polaris cannot
 *   check is "unknown" - which the router treats as ready - and never
 *   changes a key's standing. A key once refused stays refused until a
 *   provider says otherwise.
 * - A key the probe finds working again after a refusal is put back in
 *   rotation.
 *
 * Bounded and spread out, for a deployment with a great many keys:
 * `PROBE_BATCH` keys a run on the `probeDueAt` index, at most
 * `PROBE_PARALLEL` requests at once with a stagger between starts, each key
 * claimed by a conditional write first so two processes never probe the same
 * one. A key's next probe is hours away when it answered, and backs off
 * exponentially (to a day) while nothing can be learned, so a provider that
 * is down is not asked again every run. The job is leased as well.
 *
 * Every probe is free, except the one-token completion of a provider with no
 * read that says whether its account can pay; a provider billed per request (`BUDGETED_PROVIDERS`)
 * would still go through `whileServing` - none of the model providers is one.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { probeCandidates, flagSigninExpired, SIGNIN_EXPIRED_REASON, type ProbeCandidate } from "@/lib/agents/model-keys";
import { probeAccount, probedByAccount, type AccountVerdict } from "@/lib/agents/account-probe";
import { isSigninRow } from "@/lib/agents/agent-signins";
import { OUT_OF_CREDITS_REASON } from "@/lib/agents/out-of-credits";
import { probeProviderKey, type KeyCheck } from "@/lib/agents/provider-key-check";
import { readQuota } from "@/lib/agents/key-probe-view";
import type { KeyQuota, ProbeState } from "@/lib/agents/key-limits";
import { BUDGETED_PROVIDERS, type BudgetedProvider } from "@/lib/reputation-budget";
import { whileServing } from "@/lib/integrations/provider-pause";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Keys probed in one run. */
export const PROBE_BATCH = 40;
/** Requests in flight at once. */
export const PROBE_PARALLEL = 4;
/** The pause between two probe starts, so a run is a trickle, not a burst. */
export const PROBE_STAGGER_MS = 150;
/** How long a claimed key is held before another run may take it. */
export const PROBE_CLAIM_MS = 15 * MINUTE;

/** How long until a key that answered is asked again. */
export const PROBE_READY_EVERY_MS = 6 * HOUR;
/** How long until a refused key is asked again (and how long it cools). */
export const PROBE_REFUSED_EVERY_MS = 24 * HOUR;
/** How long until an account that cannot serve is asked again. */
export const PROBE_LIMITED_EVERY_MS = HOUR;
/** How long a rate-limited account is stepped over, as the router's own wait. */
export const PROBE_RATE_COOLING_MS = MINUTE;
/** The first wait after a probe that learned nothing, doubled each time. */
export const PROBE_BACKOFF_BASE_MS = 30 * MINUTE;
/** The longest a key waits between probes that learn nothing. */
export const PROBE_BACKOFF_MOST_MS = 24 * HOUR;
/** How long a key that cannot be probed at all waits before being looked at
 *  again - long, since only a code change makes it probeable. */
export const PROBE_UNPROBEABLE_MS = 7 * 24 * HOUR;

/** What one probe concluded. */
export type ProbeOutcome = "ready" | "refused" | "limited" | "unknown";

/**
 * The outcome of a check: ready when the provider accepted the key, refused
 * only for the provider's own "not this key" (401 or 403), and unknown for
 * everything else - a timeout, a rate limit, a 5xx, a workspace question, a
 * provider with no probe. Pure.
 */
export function probeOutcome(check: KeyCheck): ProbeOutcome {
    if (check.state === "valid") return "ready";
    if (check.state === "rejected" && (check.code === "invalid" || check.code === "forbidden")) return "refused";
    return "unknown";
}

/**
 * How long until the next probe: a fixed cadence for a key that answered or
 * was refused, an exponential backoff (from `PROBE_BACKOFF_BASE_MS`, capped)
 * for one that taught nothing, each spread by up to a tenth either way so the
 * keys added together do not stay together. `random` is in [0, 1). Pure.
 */
export function nextProbeDelay(outcome: ProbeOutcome, failures: number, random = 0.5): number {
    const base =
        outcome === "ready"
            ? PROBE_READY_EVERY_MS
            : outcome === "refused"
              ? PROBE_REFUSED_EVERY_MS
              : outcome === "limited"
                ? PROBE_LIMITED_EVERY_MS
              : Math.min(PROBE_BACKOFF_MOST_MS, PROBE_BACKOFF_BASE_MS * 2 ** Math.max(0, Math.min(failures, 16)));
    const spread = 0.9 + 0.2 * Math.min(Math.max(random, 0), 0.999_999);
    return Math.round(base * spread);
}

/** The state a key reads as after a probe: unknown never undoes a refusal. Pure. */
export function stateAfter(previous: string, outcome: ProbeOutcome): ProbeState {
    if (outcome !== "unknown") return outcome;
    return previous === "refused" ? "refused" : "unknown";
}

/** Where the two providers that publish one say what is left on a key; the
 *  others' quota, if any, comes in the probe's own answer (OpenRouter's key
 *  endpoint). Each is a read that runs no model. */
const QUOTA_ENDPOINTS: Readonly<Record<string, string>> = {
    siliconflow: "https://api.siliconflow.com/v1/user/info"
};

const QUOTA_TIMEOUT_MS = 8_000;
const QUOTA_BODY_MOST = 64 * 1024;

/** The provider's quota for a working key, or null. Never throws. */
async function quotaFor(provider: string, secret: string, probeBody: unknown): Promise<KeyQuota | null> {
    const fromProbe = readQuota(provider, probeBody);
    if (fromProbe) return fromProbe;
    const endpoint = QUOTA_ENDPOINTS[provider];
    if (!endpoint) return null;
    try {
        const response = await fetch(endpoint, {
            headers: { Authorization: `Bearer ${secret.trim()}`, accept: "application/json" },
            signal: AbortSignal.timeout(QUOTA_TIMEOUT_MS),
            cache: "no-store"
        });
        if (!response.ok) return null;
        const text = await response.text();
        if (text.length > QUOTA_BODY_MOST) return null;
        return readQuota(provider, JSON.parse(text));
    } catch {
        return null;
    }
}

function isBudgeted(provider: string): provider is BudgetedProvider {
    return (BUDGETED_PROVIDERS as readonly string[]).includes(provider);
}

/** Ask once, through the billed-provider gate where that applies. */
async function ask(candidate: ProbeCandidate & { secret: string }) {
    const run = () =>
        probeProviderKey(candidate.provider, candidate.secret, { workspaceId: candidate.workspaceId });
    return isBudgeted(candidate.provider) ? whileServing(candidate.provider, "key health probe", run) : run();
}

/**
 * Take a key for this run: its due time moved past the claim window, on the
 * condition it still holds the due time it was read with. False when another
 * process took it first.
 */
async function claim(candidate: ProbeCandidate, now: Date): Promise<boolean> {
    const claimed = await prisma.userModelKey.updateMany({
        where: { id: candidate.id, probeDueAt: candidate.probeDueAt },
        data: { probeDueAt: new Date(now.getTime() + PROBE_CLAIM_MS) }
    });
    return claimed.count === 1;
}

/** A checkable key asked through its provider's model list. */
async function listVerdict(candidate: ProbeCandidate & { secret: string }): Promise<AccountVerdict> {
    try {
        const { check, body } = await ask(candidate);
        const outcome = probeOutcome(check);
        if (outcome === "refused") return { kind: "refused", reason: "key" };
        if (outcome !== "ready") return { kind: "unknown" };
        return { kind: "ready", quota: await quotaFor(candidate.provider, candidate.secret, body) };
    } catch {
        return { kind: "unknown" };
    }
}

/** Cool a row for what the probe found, never over a sign-in that has to be
 *  redone, nor cutting short a longer wait already standing. */
async function cool(id: string, until: Date, reason: string): Promise<void> {
    await prisma.userModelKey.updateMany({
        where: {
            id,
            AND: [
                { OR: [{ coolingUntil: null }, { coolingUntil: { lt: until } }] },
                { OR: [{ coolingReason: null }, { coolingReason: { not: SIGNIN_EXPIRED_REASON } }] }
            ]
        },
        data: { coolingUntil: until, coolingReason: reason }
    });
}

/** Probe one claimed key and write what it said. */
async function probeOne(candidate: ProbeCandidate, now: Date, random: () => number): Promise<ProbeOutcome | "skipped"> {
    const verdict = probedByAccount(candidate)
        ? await probeAccount(candidate, { now: now.getTime() })
        : await listVerdict({ ...candidate, secret: candidate.secret! });
    if (verdict.kind === "unsupported") {
        // Nothing can be asked: said as such, and looked at again a week on.
        await prisma.userModelKey.updateMany({
            where: { id: candidate.id },
            data: {
                probeState: "unsupported",
                probeFailures: 0,
                probeDueAt: new Date(now.getTime() + PROBE_UNPROBEABLE_MS)
            }
        });
        return "skipped";
    }
    const outcome = verdict.kind;
    const failures = outcome === "unknown" ? candidate.probeFailures + 1 : 0;
    const due = new Date(now.getTime() + nextProbeDelay(outcome, candidate.probeFailures, random()));
    await prisma.userModelKey.updateMany({
        where: { id: candidate.id },
        data: {
            probeState: stateAfter(candidate.probeState, outcome),
            probedAt: now,
            probeFailures: failures,
            probeDueAt: due,
            ...(verdict.kind === "ready" ? { probeQuota: verdict.quota ? JSON.stringify(verdict.quota) : null } : {}),
            // A refused key is stepped over until it is asked again, as a
            // refused call would cool it.
            ...(verdict.kind === "refused" && verdict.reason === "key" && candidate.coolingReason !== SIGNIN_EXPIRED_REASON
                ? { coolingUntil: due, coolingReason: "key" }
                : {})
        }
    });
    // A login to redo stays out until it is signed in again.
    if (verdict.kind === "refused" && verdict.reason === "signin") await flagSigninExpired(candidate.id);
    if (verdict.kind === "limited") {
        if (verdict.reason === "rate")
            await cool(candidate.id, new Date(now.getTime() + PROBE_RATE_COOLING_MS), "rate");
        // A plan out of credit is out; a key is still asked for free models.
        else await cool(candidate.id, due, isSigninRow(candidate.provider) ? OUT_OF_CREDITS_REASON : "credit");
    }
    if (verdict.kind === "ready") {
        // Ends only what this answer disproves: a refusal, and an empty
        // account when the call was one an empty account fails.
        const ended = verdict.paid ? ["key", "credit", "paid", OUT_OF_CREDITS_REASON] : ["key"];
        if (candidate.coolingReason && ended.includes(candidate.coolingReason)) {
            await prisma.userModelKey.updateMany({
                where: { id: candidate.id, coolingReason: verdict.paid ? { in: ended } : "key" },
                data: { coolingUntil: null, coolingReason: null }
            });
        }
    }
    return outcome;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ProbeRun {
    probed: number;
    ready: number;
    refused: number;
    limited: number;
    unknown: number;
    skipped: number;
}

/**
 * One run of the probe: the keys due next, at most `batch`, `parallel` at a
 * time with `staggerMs` between starts. Never throws for one key: a key whose
 * write fails is simply due again once its claim runs out.
 */
export async function probeDueKeys(
    options: { now?: Date; batch?: number; parallel?: number; staggerMs?: number; random?: () => number } = {}
): Promise<ProbeRun> {
    const now = options.now ?? new Date();
    const batch = Math.max(1, Math.min(options.batch ?? PROBE_BATCH, 200));
    const parallel = Math.max(1, Math.min(options.parallel ?? PROBE_PARALLEL, 16));
    const stagger = options.staggerMs ?? PROBE_STAGGER_MS;
    const random = options.random ?? Math.random;
    const run: ProbeRun = { probed: 0, ready: 0, refused: 0, limited: 0, unknown: 0, skipped: 0 };
    const candidates = await probeCandidates(now, batch);
    let next = 0;
    const worker = async (lane: number) => {
        if (stagger > 0 && lane > 0) await pause(stagger * lane);
        for (;;) {
            const candidate = candidates[next++];
            if (!candidate) return;
            try {
                if (!(await claim(candidate, now))) continue;
                const outcome = await probeOne(candidate, now, random);
                run[outcome] += 1;
                if (outcome !== "skipped") run.probed += 1;
            } catch (caught) {
                console.warn("polar: key probe failed", caught instanceof Error ? caught.message : "unknown");
            }
            if (stagger > 0) await pause(stagger);
        }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, candidates.length) }, (_, lane) => worker(lane)));
    return run;
}
