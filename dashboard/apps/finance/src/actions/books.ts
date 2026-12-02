"use server";

/**
 * Finance's server actions for the books themselves: the overview, settings
 * and cost centres, accounts, categories and rules, contacts and movements.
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
import { importStatement } from "../lib/import";
import * as categories from "../lib/categories";
import { invalid, outcome, type Outcome } from "../lib/outcome";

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

export async function saveRuleAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.ruleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await categories.saveRule(actor, input.data), {}));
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
