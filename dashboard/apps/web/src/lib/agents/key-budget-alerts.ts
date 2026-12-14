/**
 * Telling a key's owner it is close to, and then at, a day or month cap of
 * its own.
 *
 * A capped key stops being handed to calls the moment it reaches its cap,
 * which is what the cap is for - but the person who set it learns that from a
 * turn answered by a different key, or by none. So at 80% and again at 100% of
 * any day or month cap (requests or tokens), the owner hears it once: a Polaris
 * notification in their own language, and, when an administrator set one, a
 * POST to the deployment's budget webhook. A key the deployment holds is
 * announced to every administrator.
 *
 * Once per key, per period, per level, across every process: the alert is a
 * row (`ModelKeyBudgetAlert`) whose unique index is the claim. The process
 * whose insert succeeds sends; every other one meets the index and stays
 * quiet. A crossing straight to 100% announces only the 100%.
 *
 * Bounded: only keys whose stored limits set something are read, a page at a
 * time by id, at most `ALERT_KEYS_PER_RUN` a run, carrying on from where the
 * last run stopped; their spend is the grouped read the router uses.
 *
 * Server-only.
 */

import { prisma, VISIBLE_USER } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import { getSetting, setSetting } from "@/lib/setting-store";
import { configuredRequest } from "@/lib/safe-fetch";
import { formatTokens } from "@/lib/polar/usage-format";
import { DEFAULT_LOCALE } from "@polaris/core";
import { getUserLocale } from "@/lib/i18n/locale-service";
import {
    DAY_LIMIT_FIELDS,
    MONTH_LIMIT_FIELDS,
    keyLimitsOf,
    type KeyLimits
} from "@/lib/agents/key-limits";
import { hasPeriodLimits, keySpend, type KeySpend } from "@/lib/polar/router/limits";
import { orgKeyRecipients } from "@/lib/polar/acting-org";

/** The shares of a cap that are announced. */
export const ALERT_LEVELS = [80, 100] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** Keys read a page. */
export const ALERT_PAGE = 500;
/** Keys looked at in one run, at most. */
export const ALERT_KEYS_PER_RUN = 5_000;

/** Where the deployment's budget webhook is stored. */
export const BUDGET_WEBHOOK_SETTING = "polar.keys.budgetWebhook";
const CURSOR_SETTING = "polar.keys.budgetCursor";
const WEBHOOK_TIMEOUT_MS = 8_000;

/** One cap a key has reached a share of. */
export interface BudgetCrossing {
    /** "d:2026-11-30" or "m:2026-11", UTC. */
    period: string;
    scope: "day" | "month";
    level: AlertLevel;
    field: (typeof DAY_LIMIT_FIELDS)[number] | (typeof MONTH_LIMIT_FIELDS)[number];
    used: number;
    cap: number;
}

/** The UTC period keys a moment falls in. Pure. */
export function periodsOf(now: Date): { day: string; month: string } {
    const iso = now.toISOString();
    return { day: `d:${iso.slice(0, 10)}`, month: `m:${iso.slice(0, 7)}` };
}

const USED: Record<BudgetCrossing["field"], (spend: KeySpend) => number> = {
    requestsPerDay: (spend) => spend.requestsToday,
    tokensPerDay: (spend) => spend.tokensToday,
    requestsPerMonth: (spend) => spend.requestsThisMonth ?? 0,
    tokensPerMonth: (spend) => spend.tokensThisMonth
};

/** The level a share of a cap has reached, or null below the first. Pure. */
export function levelOf(used: number, cap: number): AlertLevel | null {
    if (!(cap > 0)) return null;
    const share = used / cap;
    if (share >= 1) return 100;
    if (share >= 0.8) return 80;
    return null;
}

/**
 * The highest crossing of each period (the day's caps, the month's), with
 * the cap that reached it - the fullest, when two reach the same level. A
 * period below 80% on every cap has none. Pure.
 */
export function budgetCrossings(
    limits: KeyLimits,
    spend: KeySpend | undefined,
    now: Date
): BudgetCrossing[] {
    const spent: KeySpend = spend ?? {
        requestsToday: 0,
        tokensToday: 0,
        tokensThisMonth: 0,
        requestsThisMonth: 0
    };
    const periods = periodsOf(now);
    const found: BudgetCrossing[] = [];
    const groups = [
        { scope: "day" as const, period: periods.day, fields: DAY_LIMIT_FIELDS },
        { scope: "month" as const, period: periods.month, fields: MONTH_LIMIT_FIELDS }
    ];
    for (const group of groups) {
        let best: BudgetCrossing | null = null;
        for (const field of group.fields) {
            const cap = limits[field] ?? null;
            if (cap === null) continue;
            const used = USED[field](spent);
            const level = levelOf(used, cap);
            if (level === null) continue;
            if (
                !best ||
                level > best.level ||
                (level === best.level && used / cap > best.used / best.cap)
            ) {
                best = { period: group.period, scope: group.scope, level, field, used, cap };
            }
        }
        if (best) found.push(best);
    }
    return found;
}

/** Claim one alert: true when this process inserted it and so sends it. */
export async function claimAlert(keyId: string, crossing: BudgetCrossing): Promise<boolean> {
    try {
        await prisma.modelKeyBudgetAlert.create({
            data: { keyId, period: crossing.period, level: crossing.level }
        });
        return true;
    } catch (caught) {
        if ((caught as { code?: string })?.code === "P2002") return false;
        throw caught;
    }
}

/** Who hears about a key: its owner, or every administrator for the
 *  deployment's own. Bounded: the administrators of a deployment are few, and
 *  the read is capped all the same. */
async function recipients(userId: string | null, orgId: string | null = null): Promise<string[]> {
    if (userId) return [userId];
    if (orgId) return orgKeyRecipients(orgId);
    const admins = await prisma.user.findMany({
        where: { isAdmin: true, ...VISIBLE_USER },
        select: { id: true },
        take: 200
    });
    return admins.map((admin) => admin.id);
}

/** A crossing's figure, in the reader's terms. */
function amount(crossing: BudgetCrossing, locale: string): string {
    return crossing.field.startsWith("tokens")
        ? formatTokens(crossing.used, locale)
        : crossing.used.toLocaleString(locale);
}
function capAmount(crossing: BudgetCrossing, locale: string): string {
    return crossing.field.startsWith("tokens")
        ? formatTokens(crossing.cap, locale)
        : crossing.cap.toLocaleString(locale);
}

interface AlertKey {
    id: string;
    userId: string | null;
    /** Set on an organization's key, whose owner and admins hear about it. */
    orgId?: string | null;
    org?: { slug: string } | null;
    name: string;
    provider: string;
}

/** Tell the people a crossing concerns, each in their own language. */
async function announce(key: AlertKey, crossing: BudgetCrossing): Promise<void> {
    const told = await recipients(key.userId, key.orgId ?? null);
    const mine = key.userId !== null;
    const org = !mine && key.orgId ? (key.org?.slug ?? null) : null;
    const href = mine
        ? "/polar/settings/providers"
        : org
          ? `/account/organizations/${org}/polar`
          : "/admin/apps/polar/settings/providers";
    const provider = modelProviderName(key.provider);
    await Promise.all(
        told.map(async (userId) => {
            const [t, locale] = await Promise.all([
                wordsFor(userId, "polar"),
                getUserLocale(userId).catch(() => DEFAULT_LOCALE)
            ]);
            const values = {
                name: key.name,
                provider,
                used: amount(crossing, locale),
                cap: capAmount(crossing, locale),
                what: t(`gatewayKeys.alerts.what.${crossing.field}`)
            };
            return notify({
                userId,
                event: "polar.keyBudget",
                title:
                    crossing.level === 100
                        ? t(`gatewayKeys.alerts.reachedTitle.${crossing.scope}`, values)
                        : t(`gatewayKeys.alerts.nearTitle.${crossing.scope}`, values),
                body:
                    crossing.level === 100
                        ? t("gatewayKeys.alerts.reachedBody", values)
                        : t("gatewayKeys.alerts.nearBody", values),
                level: crossing.level === 100 ? "warning" : "info",
                dedupKey: `polar.keyBudget:${key.id}:${crossing.period}:${crossing.level}`,
                audience: mine || key.orgId ? undefined : "admins",
                href
            });
        })
    );
}

/** The webhook's body: what crossed, never a key, never a person. Pure. */
export function webhookPayload(key: AlertKey, crossing: BudgetCrossing, now: Date) {
    return {
        event: "polar.key.budget",
        at: now.toISOString(),
        key: {
            id: key.id,
            name: key.name,
            provider: key.provider,
            owner: key.userId ? "account" : key.orgId ? "organization" : "deployment"
        },
        period: crossing.period,
        scope: crossing.scope,
        level: crossing.level,
        limit: crossing.field,
        used: crossing.used,
        cap: crossing.cap
    };
}

/** The stored webhook address, when it is one that may be called: https, a
 *  public host (checked again at the request), not over-long. Pure. */
export function webhookAddressOf(value: string | null | undefined): string | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (trimmed.length > 2_000 || !trimmed.startsWith("https://")) return null;
    try {
        new URL(trimmed);
        return trimmed;
    } catch {
        return null;
    }
}

/** POST one crossing to the deployment's webhook. A webhook that fails is
 *  logged and not retried: the notification is the alert, the webhook a copy. */
async function postWebhook(
    address: string,
    key: AlertKey,
    crossing: BudgetCrossing,
    now: Date
): Promise<void> {
    try {
        const response = await configuredRequest(
            address,
            {
                method: "POST",
                headers: { "content-type": "application/json", "user-agent": "Polaris" },
                body: JSON.stringify(webhookPayload(key, crossing, now)),
                timeoutMs: WEBHOOK_TIMEOUT_MS
            },
            // Public addresses only: an administrator's typo should not turn
            // into a request to a service inside the deployment's network.
            { allowPrivate: false }
        );
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok) console.warn(`polar: budget webhook answered ${response.status}`);
    } catch {
        console.warn("polar: budget webhook could not be reached");
    }
}

export interface AlertRun {
    looked: number;
    sent: number;
}

/**
 * One pass: the keys with limits, a page at a time after the stored cursor,
 * their spend read in one grouped query a page, and every new crossing
 * claimed and announced. The cursor wraps to the start once the end is read.
 */
export async function sweepKeyBudgets(now = new Date()): Promise<AlertRun> {
    const webhook = webhookAddressOf(await getSetting(BUDGET_WEBHOOK_SETTING).catch(() => null));
    let cursor = (await getSetting(CURSOR_SETTING).catch(() => null)) || null;
    const run: AlertRun = { looked: 0, sent: 0 };
    while (run.looked < ALERT_KEYS_PER_RUN) {
        const page = await prisma.userModelKey.findMany({
            where: {
                enabled: true,
                NOT: { limits: "{}" },
                ...(cursor ? { id: { gt: cursor } } : {})
            },
            select: {
                id: true,
                userId: true,
                orgId: true,
                org: { select: { slug: true } },
                name: true,
                provider: true,
                limits: true
            },
            orderBy: { id: "asc" },
            take: ALERT_PAGE
        });
        if (page.length === 0) {
            cursor = null;
            break;
        }
        run.looked += page.length;
        cursor = page[page.length - 1]!.id;
        const limited = page
            .map((row) => ({ row, limits: keyLimitsOf(row.limits) }))
            .filter((entry) => hasPeriodLimits(entry.limits));
        if (limited.length > 0) {
            const spend = await keySpend(
                limited.map((entry) => entry.row.id),
                now
            );
            for (const { row, limits } of limited) {
                for (const crossing of budgetCrossings(limits, spend.get(row.id), now)) {
                    if (!(await claimAlert(row.id, crossing))) continue;
                    run.sent += 1;
                    await announce(row, crossing).catch((caught: unknown) =>
                        console.warn(
                            "polar: budget alert not delivered",
                            caught instanceof Error ? caught.message : ""
                        )
                    );
                    if (webhook) await postWebhook(webhook, row, crossing, now);
                }
            }
        }
        if (page.length < ALERT_PAGE) {
            cursor = null;
            break;
        }
    }
    await setSetting(CURSOR_SETTING, cursor).catch(() => undefined);
    return run;
}

/** Remove alerts from periods long over. Bounded by the `createdAt` index. */
export async function pruneBudgetAlerts(now = new Date()): Promise<number> {
    const removed = await prisma.modelKeyBudgetAlert.deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - 62 * 86_400_000) } }
    });
    return removed.count;
}
