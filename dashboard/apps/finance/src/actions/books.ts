"use server";

/**
 * Finance's server actions for the books themselves: the overview, settings
 * and cost centers, accounts, categories and rules, contacts and movements.
 * Every input is parsed against its schema first; the server re-checks the
 * caller's permissions and shelf on every call (`outcome`).
 */

import { z } from "zod";
import * as setup from "../lib/setup";
import * as schema from "../model/schemas";
import * as accounts from "../lib/accounts";
import * as contacts from "../lib/contacts";
import type * as views from "../model/views";
import * as movements from "../lib/movements";
import * as plan from "../lib/plan";
import * as banking from "../lib/banking";
import * as bankApps from "../lib/bank-providers";
import * as transfers from "../lib/transfers";
import * as subscriptions from "../lib/subscriptions";
import * as prices from "../lib/prices";
import * as venues from "../lib/venues";
import { financeT } from "../lib/i18n";
import type { FinanceKey } from "../../messages";
import { importStatement } from "../lib/import";
import { EXPORT_COLUMNS, buildCsv, type ExportColumn } from "../model/export";
import * as categories from "../lib/categories";
import { adminOutcome, invalid, outcome, type Outcome } from "../lib/outcome";

export async function readOverviewAction(): Promise<Outcome<{ overview: views.OverviewView }>> {
    return outcome("finance.view", async (actor) => ({ overview: await movements.readOverview(actor) }));
}

export async function readSettingsAction(): Promise<Outcome<{ settings: views.SettingsView }>> {
    return outcome("finance.view", async (actor) => ({ settings: await setup.readSettings(actor) }));
}

export async function saveSettingsAction(raw: unknown): Promise<Outcome<{ settings: views.SettingsView }>> {
    const input = schema.settingsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await setup.saveSettings(actor, input.data), { settings: await setup.readSettings(actor) }));
}

export async function saveCostCenterAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.costCenterInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ id: await setup.saveCostCenter(actor, input.data) }));
}

export async function archiveCostCenterAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await setup.archiveCostCenter(actor, input.data.id), {}));
}

export async function listAccountsAction(): Promise<Outcome<{ accounts: views.AccountView[] }>> {
    return outcome("finance.view", async (actor) => ({ accounts: await accounts.listAccounts(actor) }));
}

export async function saveAccountAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.accountInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ id: await accounts.saveAccount(actor, input.data) }));
}

export async function archiveAccountAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await accounts.archiveAccount(actor, input.data.id), {}));
}

export async function listCategoriesAction(): Promise<Outcome<{ categories: views.CategoryView[]; rules: views.RuleView[] }>> {
    return outcome("finance.view", async (actor) => {
        const [all, rules] = await Promise.all([categories.listCategories(actor), categories.listRules(actor)]);
        return { categories: all, rules };
    });
}

export async function saveCategoryAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.categoryInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ id: await categories.saveCategory(actor, input.data) }));
}

export async function removeCategoryAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await categories.removeCategory(actor, input.data.id), {}));
}

export async function saveRuleAction(raw: unknown): Promise<Outcome<{ id: string; refiled: number }>> {
    const input = schema.ruleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => categories.saveRule(actor, input.data));
}

/** Files every movement not filed by hand again, under the rules as they are now. */
export async function refileAction(): Promise<Outcome<{ refiled: number }>> {
    return outcome("finance.manage", async (actor) => ({ refiled: await categories.refileAuto(actor) }));
}

export async function pairCandidatesAction(raw: unknown): Promise<Outcome<{ candidates: views.MovementView[] }>> {
    const input = schema.pairCandidatesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ candidates: await transfers.pairCandidates(actor, input.data.movementId) }));
}

export async function pairTransferAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.pairInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await transfers.pairByHand(actor, input.data.firstId, input.data.secondId), {}));
}

export async function unpairTransferAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.pairCandidatesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await transfers.unpairByHand(actor, input.data.movementId), {}));
}

export async function removeRuleAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await categories.removeRule(actor, input.data.id), {}));
}

const contactSearch = z.object({ search: z.string().trim().max(120).default("") });

export async function listContactsAction(raw: unknown): Promise<Outcome<{ contacts: views.ContactView[] }>> {
    const input = contactSearch.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ contacts: await contacts.listContacts(actor, input.data.search) }));
}

export async function saveContactAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.contactInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ id: await contacts.saveContact(actor, input.data) }));
}

export async function addAliasAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.contactAliasInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await contacts.addAlias(actor, input.data.contactId, input.data.alias), {}));
}

export async function removeAliasAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.contactAliasInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await contacts.removeAlias(actor, input.data.contactId, input.data.alias), {}));
}

export async function mergeContactsAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.contactMergeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await contacts.mergeContacts(actor, input.data.keepId, input.data.mergeId), {}));
}

export async function removeContactAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await contacts.removeContact(actor, input.data.id), {}));
}

export async function listMovementsAction(raw: unknown): Promise<Outcome<{ page: views.MovementPage }>> {
    const input = schema.movementListInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ page: await movements.listMovements(actor, input.data) }));
}

export async function saveMovementAction(raw: unknown): Promise<Outcome<{ movement: views.MovementView }>> {
    const input = schema.movementInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ movement: await movements.saveMovement(actor, input.data) }));
}

export async function removeMovementAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await movements.removeMovement(actor, input.data.id), {}));
}

export async function setMovementCategoryAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.recategorizeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await movements.setMovementCategory(actor, input.data.movementId, input.data.categoryId), {}));
}

export async function importStatementAction(raw: unknown): Promise<Outcome<{ result: views.ImportResultView }>> {
    const input = schema.importInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ result: await importStatement(actor, input.data) }));
}

export async function categorizeManyAction(raw: unknown): Promise<Outcome<{ updated: number }>> {
    const input = schema.bulkCategorizeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ updated: await movements.setCategoryMany(actor, input.data.ids, input.data.categoryId) }));
}

/** The movements the list's filters keep, as one CSV file in the reader's language. */
export async function exportMovementsAction(raw: unknown): Promise<Outcome<{ csv: string; rows: number; truncated: boolean }>> {
    const input = schema.exportInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => {
        const [{ rows, truncated }, t] = await Promise.all([movements.exportMovements(actor, input.data), financeT()]);
        const labels = Object.fromEntries(EXPORT_COLUMNS.map((column) => [column, t(`export.columns.${column}`)])) as Record<ExportColumn, string>;
        return { csv: buildCsv(rows, labels, (type) => t(`movements.type.${type}`)), rows: rows.length, truncated };
    });
}

/**
 * The shelf's connections and which instance providers are set up. `admin`
 * says whether the reader may set them up (in Management, never here).
 */
export async function listConnectionsAction(): Promise<Outcome<{ connections: views.BankConnectionView[]; apps: views.BankProviderAppView[]; admin: boolean; paypalPartner: boolean }>> {
    return outcome("finance.manage", async (actor) => {
        const [connections, apps, partner, t] = await Promise.all([banking.listConnections(actor), bankApps.readProviderApps(), bankApps.readPayPalPartner(), financeT()]);
        return {
            connections: connections.map((one) => ({ ...one, lastError: one.lastError ? t(one.lastError as FinanceKey) : "" })),
            apps,
            admin: actor.user.isAdmin,
            paypalPartner: partner.configured
        };
    });
}

/** The instance's provider applications and the redirect URL Enable Banking needs, for the administrator's settings. */
export async function readProviderAppsAction(): Promise<Outcome<{ apps: views.BankProviderAppView[]; redirectUrl: string; paypalPartner: views.PayPalPartnerView }>> {
    return adminOutcome(async () => {
        const [apps, redirectUrl, paypalPartner] = await Promise.all([bankApps.readProviderApps(), bankApps.enableBankingRedirectUrl(), bankApps.readPayPalPartner()]);
        return { apps, redirectUrl, paypalPartner };
    });
}

/** Checks the instance's PayPal partner credentials with PayPal and keeps them sealed. Administrators only. */
export async function savePayPalPartnerAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.paypalPartnerInput.safeParse(raw);
    if (!input.success) return invalid();
    return adminOutcome(async (userId) => (await bankApps.savePayPalPartner(userId, input.data), {}));
}

/** Switches PayPal partner mode off for the whole instance. Administrators only. */
export async function removePayPalPartnerAction(): Promise<Outcome<object>> {
    return adminOutcome(async (userId) => (await bankApps.removePayPalPartner(userId), {}));
}

/** Starts PayPal's consent page for the shelf (partner mode); the screen sends the person to the address it answers. */
export async function startPayPalPartnerAction(raw: unknown): Promise<Outcome<{ url: string }>> {
    const input = schema.paypalPartnerStartInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ url: await bankApps.startPayPalPartner(actor, input.data) }));
}

/** Checks the instance's Enable Banking application with Enable Banking and keeps it sealed. Administrators only. */
export async function saveProviderAppAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.providerAppInput.safeParse(raw);
    if (!input.success) return invalid();
    return adminOutcome(async (userId) => (await bankApps.saveEnableBankingApp(userId, input.data), {}));
}

/** Switches a provider off for the whole instance. Administrators only. */
export async function removeProviderAppAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.providerOnlyInput.safeParse(raw);
    if (!input.success) return invalid();
    return adminOutcome(async (userId) => (await bankApps.removeProviderApp(userId, input.data.provider), {}));
}

export async function listBanksAction(raw: unknown): Promise<Outcome<{ banks: views.BankChoiceView[] }>> {
    const input = schema.bankListInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ banks: await bankApps.listBanks(actor, input.data.country) }));
}

/** Starts a sign-in at the person's bank; the screen sends them to the address it answers. */
export async function startEnableBankingAction(raw: unknown): Promise<Outcome<{ url: string }>> {
    const input = schema.enableBankingStartInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ url: await bankApps.startEnableBanking(actor, input.data) }));
}

export async function connectPayPalAction(raw: unknown): Promise<Outcome<{ id: string; added: number }>> {
    const input = schema.paypalConnectInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => {
        const id = await bankApps.connectPayPal(actor, input.data);
        // The first sync runs now; a failure there leaves the connection to retry from its row.
        const synced = await banking.syncConnection(actor, id).catch(() => ({ added: 0 }));
        return { id, added: synced.added };
    });
}

export async function connectBankAction(raw: unknown): Promise<Outcome<{ id: string; added: number }>> {
    const input = schema.connectBankInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => {
        const id = await banking.connectSimpleFin(actor, input.data.token, input.data.label);
        // The first sync runs now; a failure there leaves the connection to retry from its row.
        const synced = await banking.syncConnection(actor, id).catch(() => ({ added: 0 }));
        return { id, added: synced.added };
    });
}

export async function syncBankAction(raw: unknown): Promise<Outcome<{ added: number; accounts: number }>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => banking.syncConnection(actor, input.data.id));
}

export async function removeBankAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await banking.removeConnection(actor, input.data.id), {}));
}

export async function readSubscriptionsAction(): Promise<Outcome<{ page: views.SubscriptionsPageView }>> {
    return outcome("finance.view", async (actor) => ({ page: await subscriptions.readSubscriptionsPage(actor) }));
}

export async function saveSubscriptionAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.subscriptionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ id: await subscriptions.saveSubscription(actor, input.data) }));
}

export async function removeSubscriptionAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await subscriptions.removeSubscription(actor, input.data.id), {}));
}

export async function changeArrangementAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.arrangementInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await subscriptions.changeArrangement(actor, input.data), {}));
}

export async function decideRecurringAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.recurringDecisionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await subscriptions.decideRecurring(actor, input.data.id, input.data.decision), {}));
}

export async function findRecurringAction(): Promise<Outcome<{ page: views.SubscriptionsPageView }>> {
    return outcome("finance.manage", async (actor) => (await subscriptions.refreshRecurring(actor), { page: await subscriptions.readSubscriptionsPage(actor) }));
}

export async function readPlanAction(): Promise<Outcome<{ plan: views.PlanView }>> {
    return outcome("finance.view", async (actor) => ({ plan: await plan.readPlan(actor) }));
}

export async function readInsightsAction(): Promise<Outcome<{ insights: views.InsightsView }>> {
    return outcome("finance.view", async (actor) => ({ insights: await plan.readInsights(actor) }));
}

export async function saveBudgetAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.budgetInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.saveBudget(actor, input.data), {}));
}

export async function saveDebtAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.debtInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.saveDebt(actor, input.data), {}));
}

export async function addDebtPaymentAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.debtPaymentInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.addDebtPayment(actor, input.data), {}));
}

export async function saveGoalAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.goalInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.saveGoal(actor, input.data), {}));
}

export async function addContributionAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.contributionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.addContribution(actor, input.data), {}));
}

const planItemInput = z.object({ kind: z.enum(["budget", "debt", "goal"]), id: z.string().uuid() });

export async function removePlanItemAction(raw: unknown): Promise<Outcome<object>> {
    const input = planItemInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await plan.removePlanItem(actor, input.data.kind, input.data.id), {}));
}

export async function readPricesAction(raw: unknown): Promise<Outcome<{ prices: views.PricesView; can: { record: boolean; manage: boolean } }>> {
    const input = schema.priceListInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({
        prices: await prices.readPrices(actor, input.data),
        can: { record: actor.can.purchases, manage: actor.can.manage }
    }));
}

export async function recordPriceAction(raw: unknown): Promise<Outcome<{ recorded: prices.RecordedPrice }>> {
    const input = schema.priceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.purchases", async (actor) => ({ recorded: await prices.recordPrice(actor, input.data) }));
}

export async function reviewPriceAction(raw: unknown): Promise<Outcome<{ recorded: prices.RecordedPrice }>> {
    const input = schema.priceReviewInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.purchases", async (actor) => ({ recorded: await prices.reviewPrice(actor, input.data.id, input.data.decision) }));
}

export async function setPriceThresholdAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.priceThresholdInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await prices.setPriceThreshold(actor, input.data.thresholdBps), {}));
}

/** What a venue sync books, in the reader's words. */
async function venueWords() {
    const t = await financeT();
    return {
        sales: (day: string) => t("venues.salesConcept", { day }),
        refunds: (month: string) => t("venues.refundsConcept", { month }),
        purchase: (number: number) => t("venues.purchaseConcept", { number })
    };
}

export async function readVenuesAction(): Promise<Outcome<{ page: views.VenuesPageView }>> {
    return outcome("finance.view", async (actor) => {
        const [links, providers] = await Promise.all([venues.listVenueLinks(actor), venues.venueProviders(actor)]);
        return { page: { links, providers, business: actor.shelf.orgId !== null, canManage: actor.can.manage } };
    });
}

/** Reads again every linked venue not read in the last 15 minutes; the screen calls it after it has drawn. */
export async function syncStaleVenuesAction(): Promise<Outcome<{ synced: number }>> {
    return outcome("finance.manage", async (actor) => ({ synced: await venues.syncStaleVenues(actor, await venueWords()) }));
}

export async function linkVenueAction(raw: unknown): Promise<Outcome<{ id: string; months: number }>> {
    const input = schema.venueLinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => {
        const id = await venues.linkVenue(actor, input.data);
        // The history comes in now; a failure here leaves the link, which says why and syncs again later.
        const synced = await venues.syncVenue(actor, id, await venueWords()).catch(() => ({ months: 0 }));
        return { id, months: synced.months };
    });
}

export async function syncVenueAction(raw: unknown): Promise<Outcome<{ months: number }>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => venues.syncVenue(actor, input.data.id, await venueWords()));
}

export async function unlinkVenueAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await venues.unlinkVenue(actor, input.data.id), {}));
}

export async function readVenueMetricsAction(raw: unknown): Promise<Outcome<{ metrics: views.VenueMetricsView }>> {
    const input = schema.venueMetricsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ metrics: await venues.readVenueMetrics(actor, input.data.linkId, input.data.from, input.data.to) }));
}
