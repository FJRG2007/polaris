"use server";

/**
 * Finance's server actions for the second round: subscription charges per
 * period, exceptions to a recurring schedule, group budgets, the wishlist,
 * risk capital, the change history, the charts per period, the PDF report
 * and the calendar feed. Every input is parsed against its schema first; the
 * server re-checks the caller's permissions and shelf on every call.
 */

import * as extras from "../lib/extras";
import * as report from "../lib/report";
import * as charges from "../lib/charges";
import * as history from "../lib/history";
import * as schema from "../model/schemas";
import * as calendar from "../lib/calendar";
import type * as views from "../model/views";
import { FinanceRefusal } from "../lib/errors";
import type { FinanceActor } from "../lib/access";
import { listSubscriptions } from "../lib/subscriptions";
import { invalid, outcome, type Outcome } from "../lib/outcome";

async function subscriptionOf(actor: FinanceActor, id: string): Promise<views.SubscriptionView> {
    const found = (await listSubscriptions(actor)).find((one) => one.id === id);
    if (!found) throw new FinanceRefusal("errors.notFound");
    return found;
}

export async function chargeCandidatesAction(raw: unknown): Promise<Outcome<{ candidates: views.ChargeCandidateView[] }>> {
    const input = schema.chargeCandidatesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ candidates: await charges.chargeCandidates(actor, await subscriptionOf(actor, input.data.subscriptionId), input.data.periodStart) }));
}

export async function linkChargeAction(raw: unknown): Promise<Outcome<{ periodStart: string }>> {
    const input = schema.chargeLinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ periodStart: await charges.linkCharge(actor, await subscriptionOf(actor, input.data.subscriptionId), input.data.movementId) }));
}

export async function unlinkChargeAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.chargeUnlinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await charges.unlinkCharge(actor, await subscriptionOf(actor, input.data.subscriptionId), input.data.periodStart), {}));
}

export async function saveExceptionAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.exceptionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.saveException(actor, input.data), {}));
}

export async function removeExceptionAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.exceptionRemoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.removeException(actor, input.data.patternId, input.data.occurrence), {}));
}

export async function saveGroupBudgetAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.groupBudgetInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.saveGroupBudget(actor, input.data), {}));
}

export async function saveWishAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.wishInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.saveWish(actor, input.data), {}));
}

export async function addWishPriceAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.wishPriceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.addWishPrice(actor, input.data), {}));
}

export async function markWishBoughtAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.wishBoughtInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.markWishBought(actor, input.data), {}));
}

export async function saveVentureAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.ventureInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.saveVenture(actor, input.data), {}));
}

export async function addRiskEntryAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.riskEntryInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.addRiskEntry(actor, input.data), {}));
}

export async function removeExtraAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.extraRemoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.removeExtra(actor, input.data.kind, input.data.id), {}));
}

export async function readHistoryAction(raw: unknown): Promise<Outcome<{ history: views.HistoryView }>> {
    const input = schema.historyInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ history: await history.readHistory(actor, input.data.before) }));
}

export async function readPeriodsAction(raw: unknown): Promise<Outcome<{ periods: views.PeriodsView }>> {
    const input = schema.periodsInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ periods: await report.readPeriods(actor, input.data.granularity) }));
}

/** The report as base64, for the browser to save; it is never stored. */
export async function exportReportAction(raw: unknown): Promise<Outcome<{ fileName: string; base64: string }>> {
    const input = schema.reportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => {
        const made = await report.buildReport(actor, input.data.from, input.data.to);
        return { fileName: made.fileName, base64: Buffer.from(made.bytes).toString("base64") };
    });
}

export async function readCalendarFeedAction(): Promise<Outcome<{ feed: views.CalendarFeedView }>> {
    return outcome("finance.manage", async (actor) => ({ feed: await calendar.readCalendarFeed(actor) }));
}

export async function makeCalendarFeedAction(): Promise<Outcome<{ path: string }>> {
    return outcome("finance.manage", async (actor) => ({ path: await calendar.makeCalendarFeed(actor) }));
}

export async function removeCalendarFeedAction(): Promise<Outcome<object>> {
    return outcome("finance.manage", async (actor) => (await calendar.removeCalendarFeed(actor), {}));
}
