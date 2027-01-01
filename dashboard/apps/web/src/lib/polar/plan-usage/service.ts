/**
 * Plan usage, read once for everybody looking at it.
 *
 * A provider is asked no more often than its floor, one caller at a time per
 * account (a conditional update on the row claims the read, so a second
 * process does not repeat it), and backs off when it fails or says to wait.
 * The scheduled pass keeps reading only accounts looked at or used in the last
 * day.
 *
 * Server-only.
 */

import * as store from "./store";
import * as shape from "./shape";
import { prisma } from "@polaris/db";
import * as readers from "./readers";
import { coalescer } from "@/lib/coalesce";
import { planAccountsOf, type PlanAccountRef } from "./accounts";
import { parseClaudeRateEvent, parseClaudeStatusLine } from "./parsers";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 86_400_000;

/** How often an account being watched is read again. */
export const READ_EVERY_MS = 15 * MINUTE;
/** The closest two reads of one account may be, asked for by hand included. */
export const floorOf = (provider: shape.PlanProvider): number =>
    provider === "claude" ? 5 * MINUTE : 30 * SECOND;
/** A sign-in that may not read usage is asked again once a day. */
export const NO_ACCESS_WAIT_MS = DAY;
/** An account nobody looked at or used for this long is left alone. */
export const WATCHED_MS = DAY;
const VIEW_EVERY_MS = 5 * MINUTE;
const SWEEP_ROWS = 40;

/** When to read next, after an outcome. Pure. */
export function waitAfter(
    provider: shape.PlanProvider,
    outcome: readers.ReadOutcome,
    failures: number
): number {
    if (outcome.ok) return READ_EVERY_MS;
    if (outcome.status === "no-access") return NO_ACCESS_WAIT_MS;
    const backoff = Math.min(
        READ_EVERY_MS,
        30 * SECOND * 2 ** Math.min(Math.max(0, failures - 1), 10)
    );
    return Math.max(floorOf(provider), backoff, outcome.retryAfterMs ?? 0);
}

/** The reading after an outcome: a failed read keeps the last figures. Pure. */
export function readingAfter(
    previous: shape.PlanReading,
    outcome: readers.ReadOutcome,
    plan: string | null,
    now: number
): shape.PlanReading {
    if (outcome.ok)
        return {
            ...outcome.parsed,
            plan: outcome.parsed.plan ?? plan,
            status: "ok",
            notice: outcome.notice,
            readAt: now
        };
    // Figures that came another way (a running session) stay good although
    // this sign-in cannot ask for them.
    const status =
        outcome.status === "no-access" && previous.status === "ok" && previous.windows.length > 0
            ? "ok"
            : outcome.status;
    return { ...previous, plan: previous.plan ?? plan, status };
}

const inFlight = coalescer<store.PlanRow | null>();

/** Read one account if it is due (or asked for and past its floor), and store it. */
export async function refreshAccount(
    account: PlanAccountRef,
    row: store.PlanRow,
    {
        force = false,
        request,
        now = Date.now()
    }: { force?: boolean; request?: readers.UsageRequest; now?: number } = {}
): Promise<store.PlanRow | null> {
    const since = row.checkedAt ? now - row.checkedAt.getTime() : Number.POSITIVE_INFINITY;
    // A refresh by hand never cuts short a wait the provider asked for.
    const held = store.readingOf(row).status === "rate-limited" && row.nextReadAt.getTime() > now;
    const due = force
        ? !held && since >= floorOf(account.provider)
        : row.nextReadAt.getTime() <= now;
    if (!due) return row;
    return inFlight.run(account.id, async () => {
        const claim = await store.planRows().updateMany({
            where: { keyId: account.id, nextReadAt: row.nextReadAt },
            data: {
                nextReadAt: new Date(now + floorOf(account.provider)),
                checkedAt: new Date(now)
            }
        });
        if (claim.count === 0) return store.planRows().findUnique({ where: { keyId: account.id } });
        const credential = await account.credential().catch(() => "unreachable" as const);
        const outcome: readers.ReadOutcome =
            typeof credential === "string"
                ? {
                      ok: false,
                      status: credential === "signed-out" ? "signed-out" : "error",
                      retryAfterMs: null
                  }
                : await readers.readUsage(credential, request, now);
        // Read again: a running session may have written while we waited.
        const latest = (await store.planRows().findUnique({ where: { keyId: account.id } })) ?? row;
        const reading = readingAfter(store.readingOf(latest), outcome, account.plan, now);
        const failures = outcome.ok ? 0 : latest.failures + 1;
        const next = {
            reading,
            history: outcome.ok
                ? store.addSample(store.historyOf(latest), reading.windows, now)
                : store.historyOf(latest),
            failures,
            checkedAt: new Date(now),
            nextReadAt: new Date(now + waitAfter(account.provider, outcome, failures))
        };
        await store.planRows().updateMany({ where: { keyId: account.id }, data: next });
        return { ...latest, ...next };
    });
}

async function rowFor(
    account: PlanAccountRef,
    userId: string,
    row: store.PlanRow | undefined,
    now: number
) {
    if (row && now - row.viewedAt.getTime() < VIEW_EVERY_MS) return row;
    const view = {
        where: { keyId: account.id },
        create: {
            keyId: account.id,
            userId,
            provider: account.provider,
            history: [],
            nextReadAt: new Date(now),
            viewedAt: new Date(now)
        },
        update: { viewedAt: new Date(now) }
    };
    // Two first views at once can both try to create the row: the second updates it.
    return store
        .planRows()
        .upsert(view)
        .catch(() => store.planRows().upsert(view));
}

/** A person's own accounts and what was last read of each, reading those due. */
export async function planUsageFor(
    userId: string,
    {
        force = false,
        request,
        now = Date.now()
    }: { force?: boolean; request?: readers.UsageRequest; now?: number } = {}
): Promise<shape.PlanAccountUsage[]> {
    const accounts = await planAccountsOf(userId);
    if (accounts.length === 0) return [];
    const rows = await store
        .planRows()
        .findMany({ where: { keyId: { in: accounts.map((account) => account.id) } } });
    const byId = new Map(rows.map((row) => [row.keyId, row]));
    return Promise.all(
        accounts.map(async (account) => {
            const row = await rowFor(account, userId, byId.get(account.id), now);
            const fresh = await refreshAccount(account, row, { force, request, now }).catch(
                (error: unknown) => {
                    console.warn(
                        "[plan-usage] read failed:",
                        error instanceof Error ? error.message : "unknown"
                    );
                    return row;
                }
            );
            const reading = store.readingOf(fresh);
            return {
                id: account.id,
                provider: account.provider,
                name: account.name,
                reading: { ...reading, plan: reading.plan ?? account.plan },
                history: store.historyOf(fresh)
            };
        })
    );
}

/** The scheduled pass: the accounts due that somebody watched or used lately. */
export async function sweepPlanUsage(
    now = Date.now(),
    request?: readers.UsageRequest
): Promise<number> {
    const due = await store.planRows().findMany({
        where: {
            nextReadAt: { lte: new Date(now) },
            viewedAt: { gte: new Date(now - WATCHED_MS) }
        },
        orderBy: { nextReadAt: "asc" },
        take: SWEEP_ROWS
    });
    const owners = new Map<string, store.PlanRow[]>();
    for (const row of due) owners.set(row.userId, [...(owners.get(row.userId) ?? []), row]);
    let read = 0;
    // One owner at a time: a handful of requests in flight, never one per row.
    for (const [userId, rows] of owners) {
        const accounts = await planAccountsOf(userId);
        await Promise.all(
            rows.map(async (row) => {
                const account = accounts.find((entry) => entry.id === row.keyId);
                if (!account) {
                    // Switched off or no longer readable: stop coming back to it.
                    await store.planRows().updateMany({
                        where: { keyId: row.keyId },
                        data: { nextReadAt: new Date(now + NO_ACCESS_WAIT_MS) }
                    });
                    return;
                }
                await refreshAccount(account, row, { request, now }).catch(() => null);
                read += 1;
            })
        );
    }
    return read;
}

/** Merge windows a running session reported into what is stored. Pure. */
export function mergeWindows(
    stored: readonly shape.PlanWindow[],
    live: readonly shape.PlanWindow[]
): shape.PlanWindow[] {
    const merged = new Map(stored.map((window) => [shape.windowKey(window), window]));
    for (const window of live) {
        const before = merged.get(shape.windowKey(window));
        // An event that names no figure keeps the one of the same period.
        const samePeriod =
            before?.resetsAt != null &&
            window.resetsAt != null &&
            Math.abs(before.resetsAt - window.resetsAt) < MINUTE;
        merged.set(shape.windowKey(window), {
            ...window,
            usedPercent: window.usedPercent ?? (samePeriod ? (before?.usedPercent ?? null) : null)
        });
    }
    return [...merged.values()];
}

const LIVE_EVERY_MS = 30 * SECOND;

/** Keep what Claude Code itself reported for one of this person's own accounts. */
export async function noteClaudeWindows(
    userId: string,
    accountId: string | null | undefined,
    live: readonly shape.PlanWindow[],
    now = Date.now()
): Promise<void> {
    if (live.length === 0) return;
    const account = (await planAccountsOf(userId)).find(
        (entry) => entry.provider === "claude" && (!accountId || entry.id === accountId)
    );
    if (!account) return;
    const row = await rowFor(account, userId, undefined, now);
    const before = store.readingOf(row);
    const windows = mergeWindows(before.windows, live);
    if (
        before.readAt &&
        now - before.readAt < LIVE_EVERY_MS &&
        JSON.stringify(windows) === JSON.stringify(before.windows)
    )
        return;
    await store.planRows().updateMany({
        where: { keyId: account.id },
        data: {
            reading: {
                ...before,
                windows,
                status: "ok",
                plan: before.plan ?? account.plan,
                readAt: now
            },
            history: store.addSample(store.historyOf(row), windows, now)
        }
    });
}

/** A `rate_limit_event` of a server turn. Best effort. */
export async function noteClaudeRateEvent(
    userId: string,
    accountId: string | undefined,
    info: unknown
): Promise<void> {
    const window = parseClaudeRateEvent(info);
    if (window) await noteClaudeWindows(userId, accountId, [window]);
}

const linesSeen = new Map<string, { figures: string; at: number }>();
const LINES_MOST = 1000;

/** The status line of a Code session on a stored Claude account. Best effort. */
export async function noteSessionStatusLine(
    sessionId: string,
    payload: unknown,
    now = Date.now()
): Promise<void> {
    const windows = parseClaudeStatusLine(payload);
    if (windows.length === 0) return;
    // A status line runs on every message: the same figures are not stored twice.
    const figures = JSON.stringify(windows);
    const seen = linesSeen.get(sessionId);
    if (seen && seen.figures === figures && now - seen.at < LIVE_EVERY_MS) return;
    if (linesSeen.size >= LINES_MOST) linesSeen.clear();
    linesSeen.set(sessionId, { figures, at: now });
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { startedById: true, accountId: true, useMachineLogin: true }
    });
    // A machine's own login is not one of the stored accounts.
    if (!session?.startedById || session.useMachineLogin) return;
    await noteClaudeWindows(session.startedById, session.accountId, windows, now);
}

export type RedeemOutcome = readers.ResetOutcome | "not-yours" | "failed";

const redeeming = coalescer<RedeemOutcome>();

/** Spend one Codex reset credit of one of this person's own accounts, then read it again. */
export async function redeemCodexReset(
    userId: string,
    accountId: string,
    idempotencyKey: string,
    { request, now = Date.now() }: { request?: readers.UsageRequest; now?: number } = {}
): Promise<RedeemOutcome> {
    const account = (await planAccountsOf(userId)).find(
        (entry) => entry.id === accountId && entry.provider === "codex"
    );
    if (!account) return "not-yours";
    // One at a time per account: a second tab asking meanwhile gets this answer.
    return redeeming.run(accountId, async () => {
        const credential = await account.credential();
        if (typeof credential === "string") return "failed";
        const outcome = await readers.consumeCodexReset(credential.secret, idempotencyKey, request);
        if (!outcome) return "failed";
        const row = await rowFor(account, userId, undefined, now);
        // Past the floor on purpose: the figures just changed.
        await refreshAccount(
            account,
            { ...row, checkedAt: null },
            { force: true, request, now }
        ).catch(() => null);
        return outcome;
    });
}
