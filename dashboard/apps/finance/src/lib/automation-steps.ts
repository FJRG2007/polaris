/**
 * The automation steps Finance's manifest declares (`automationSteps` in
 * package.json), done. This is how another app's events reach the books
 * without either app knowing the other: an automation that starts on, say,
 * Hospitality's "Z report closed" records the counted cash as income here,
 * reading the amount from the event by name.
 *
 * The dashboard has already checked each step's settings against its declared
 * fields and the run-as account against its permission; these decide the
 * shelf (the account's own, or an organization's it may change) and do the
 * work through the same functions the screens call.
 *
 * Server-only.
 */

import { financeDb } from "./db";
import { financeTFor } from "./i18n";
import { actorOnShelf } from "./access";
import { FinanceRefusal } from "./errors";
import { saveMovement } from "./movements";
import { stepAmount } from "../model/step-amount";
import type { AppHostTypes } from "@polaris/app-host";

type AppStepHandler = AppHostTypes["AppStepHandler"];

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function refusal(actorId: string, key: Parameters<Awaited<ReturnType<typeof financeTFor>>["t"]>[0]) {
    return { refused: (await financeTFor(actorId)).t(key) };
}

/** Records income or an expense on one account. */
const recordMovement: AppStepHandler = async (input, context) => {
    const accountId = str(input.accountId);
    if (!accountId || !UUID.test(accountId)) return refusal(context.actorId, "automation.accountGone");
    const db = await financeDb();
    const [account] = await db.query<{ shelf_key: string; currency: string }>(
        "SELECT shelf_key, currency FROM account WHERE id = $1::uuid AND archived = false",
        accountId
    );
    if (!account) return refusal(context.actorId, "automation.accountGone");
    const actor = await actorOnShelf(context.actorId, account.shelf_key);
    if (!actor?.can.manage) return refusal(context.actorId, "errors.forbidden");
    const amountCents = stepAmount(input, context.trigger);
    if (amountCents === null) return refusal(context.actorId, "automation.noAmount");
    const categoryId = str(input.categoryId);
    const type = input.type === "expense" ? "expense" : "income";
    const { t } = await financeTFor(context.actorId);
    try {
        const saved = await saveMovement(actor, {
            accountId,
            costCenterId: null,
            type,
            amountCents,
            currency: account.currency,
            date: new Date().toISOString().slice(0, 10),
            concept: (str(input.concept) ?? t("automation.defaultConcept")).slice(0, 300),
            notes: "",
            method: "",
            categoryId: categoryId && UUID.test(categoryId) ? categoryId : null,
            contactId: null
        });
        return { output: { movementId: saved.id, amountCents } };
    } catch (caught) {
        if (caught instanceof FinanceRefusal) return { refused: t(caught.key, caught.values) };
        throw caught;
    }
};

export const financeSteps: Readonly<Record<string, AppStepHandler>> = {
    "finance.action.recordMovement": recordMovement
};
