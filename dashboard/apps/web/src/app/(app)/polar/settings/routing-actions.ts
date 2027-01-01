"use server";

/**
 * The Routing section of Polar's settings: a person's own fallback list and
 * coding-tool models, or the deployment's when they set none.
 *
 * The gate, and nothing else: every action establishes the signed-in person and
 * their Polar access before it reads or writes their own routing. Somebody
 * viewing as another account reads, and never writes.
 */

import { polarUsageExtras } from "@/lib/polar/usage-extras";
import { usageInsights } from "@/lib/polar/usage-insights";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import { retryLimitedSession } from "@/lib/agents/account-rotation";
import { scopesAvailableTo } from "@polaris/auth";
import { polarAccessFor } from "@/lib/polar/access";
import * as core from "@polaris/core";
import { getTranslations } from "@/lib/i18n/request";
import { codeUsageFor, type CodeUsage } from "@/lib/agents/limit-history";
import {
    POLAR_USAGE_RANGES,
    polarUsageReport,
    type PolarUsageReport
} from "@/lib/polar/usage-report";
import { setOwnRouting } from "@/lib/polar/router/store";
import { checkRouting, pinnedKeyIds, routingRefusalKey } from "@/lib/polar/routing-keys";
import { rateLimit } from "@/lib/rate-limit-service";
import { applyProfileOp, profileOpSchema, type PolarRouting } from "@/lib/polar/routing";
import { routeScoresFor, type RouteScoreRow } from "@/lib/polar/routing-scores";
import {
    routingScreenFor,
    routingUsageFor,
    type RoutingScreen,
    type RoutingUsage
} from "@/lib/polar/routing-screen";

async function caller() {
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    return access.use ? { user, access } : null;
}

export async function loadRoutingAction(): Promise<{ screen?: RoutingScreen; error?: string }> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    return { screen: await routingScreenFor(found.user.id, found.access) };
}

export async function loadRoutingUsageAction(): Promise<{ usage?: RoutingUsage; error?: string }> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    return { usage: await routingUsageFor(found.user.id) };
}

/** This person's spend over a period: per day, per model, per chat. */
export async function loadUsageReportAction(
    range: unknown
): Promise<{ report?: PolarUsageReport; error?: string }> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    const parsed = z.enum(POLAR_USAGE_RANGES).safeParse(range);
    if (!parsed.success) return { error: (await getTranslations("polar"))("usageReport.failed") };
    // The breakdowns are extra: a report without them still draws.
    const [report, insights, extras] = await Promise.all([
        polarUsageReport(found.user.id, parsed.data),
        usageInsights(found.user.id, parsed.data).catch(() => undefined),
        polarUsageExtras(found.user.id, parsed.data).catch(() => undefined)
    ]);
    return {
        report: { ...report, ...(insights ? { insights } : {}), ...(extras ? { extras } : {}) }
    };
}

/** An agent's name as the catalog gives it, else its id. */
export type LabelledCodeUsage = CodeUsage & {
    readonly labels: Readonly<Record<string, string>>;
    /** The sessions still waiting on a limit, which can be tried now. */
    readonly waiting: readonly string[];
};

/** What this person's Code sessions spent this month and the limits they hit. */
export async function loadCodeUsageAction(): Promise<{
    usage?: LabelledCodeUsage;
    error?: string;
}> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    const usage = await codeUsageFor(found.user.id);
    const labels: Record<string, string> = {};
    for (const cli of new Set([
        ...usage.byAgent.map((row) => row.cli),
        ...usage.limits.map((row) => row.cli)
    ]))
        labels[cli] = core.agentCliById(cli)?.label ?? cli;
    const held = await prisma.agentSession.findMany({
        where: { startedById: found.user.id, limitWaitUntil: { gt: new Date() } },
        select: { id: true },
        take: 50
    });
    return { usage: { ...usage, labels, waiting: held.map((row) => row.id) } };
}

/** Try a session waiting on a limit now: the provider granted a reset. */
export async function retryLimitedSessionAction(input: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const found = await caller();
    if (!found) return { error: t("routing.errors.noAccess") };
    if (found.user.viewingAs) return { error: t("routing.errors.viewingAs") };
    const parsed = z.object({ sessionId: z.string().uuid() }).safeParse(input);
    if (!parsed.success || !(await retryLimitedSession(found.user.id, parsed.data.sessionId)))
        return { error: t("codeUsage.tryNowFailed") };
    return {};
}

/** Save this person's own routing, held to the keys they may spend. */
export async function saveRoutingAction(input: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const found = await caller();
    if (!found) return { error: t("routing.errors.noAccess") };
    if (found.user.viewingAs) return { error: t("routing.errors.viewingAs") };
    const screen = await routingScreenFor(found.user.id, found.access);
    const checked = checkRouting(input, screen.keys, pinnedKeyIds(screen.own ?? screen.deployment));
    if (!checked.ok) return { error: t(routingRefusalKey(checked.refusal)) };
    await setOwnRouting(found.user.id, checked.routing);
    return {};
}

/** Routing writes one person may make a minute: a person dragging profiles
 *  about makes a few; a script hammering the action is held off. */
const ROUTING_WRITES_PER_MINUTE = 60;

/**
 * One change to this person's routing profiles: add, rename, remove, reorder,
 * pick the default, or set one's strategy and pool. Applied to their own
 * routing - or, while they follow the deployment's, to a copy of it, which
 * becomes their own - checked whole, and stored. Answers the routing as
 * stored, so the screen shows exactly what was kept.
 */
export async function applyProfileOpAction(
    input: unknown
): Promise<{ routing?: PolarRouting; error?: string }> {
    const t = await getTranslations("polar");
    const found = await caller();
    if (!found) return { error: t("routing.errors.noAccess") };
    if (found.user.viewingAs) return { error: t("routing.errors.viewingAs") };
    const limited = await rateLimit(
        `polar-routing:${found.user.id}`,
        ROUTING_WRITES_PER_MINUTE,
        60_000
    );
    if (!limited.ok) return { error: t("gatewayRouting.errors.tooFast") };
    const op = profileOpSchema.safeParse(input);
    if (!op.success) return { error: t("routing.errors.invalid") };
    const screen = await routingScreenFor(found.user.id, found.access);
    const current = screen.own ?? screen.deployment;
    const applied = applyProfileOp(current, op.data);
    if (!applied.ok) return { error: t(routingRefusalKey(applied.refusal)) };
    const checked = checkRouting(applied.routing, screen.keys, pinnedKeyIds(current));
    if (!checked.ok) return { error: t(routingRefusalKey(checked.refusal)) };
    await setOwnRouting(found.user.id, checked.routing);
    return { routing: checked.routing };
}

/** The live record of the models this person's routing lands on. */
export async function loadRouteScoresAction(): Promise<{ rows?: RouteScoreRow[]; error?: string }> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    const screen = await routingScreenFor(found.user.id, found.access);
    return {
        rows: await routeScoresFor(found.user.id, screen.own ?? screen.deployment, found.access)
    };
}

/** Go back to the deployment's routing. */
export async function resetRoutingAction(): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const found = await caller();
    if (!found) return { error: t("routing.errors.noAccess") };
    if (found.user.viewingAs) return { error: t("routing.errors.viewingAs") };
    await setOwnRouting(found.user.id, null);
    return {};
}

/** What the editor block can offer this person, from the checks the server
 *  makes: Polar itself (`compat/auth.ts` refuses a key whose owner may not
 *  use it), and a key with the Polar permission (`createApiKeyAction` mints
 *  only scopes the owner holds). */
export async function editorSetupAccessAction(): Promise<{ use: boolean; keys: boolean }> {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) return { use: false, keys: false };
    const keys = (await scopesAvailableTo(user.id, user.isAdmin)).includes("polar.use");
    return { use: true, keys };
}
