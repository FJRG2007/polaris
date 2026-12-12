"use server";

/**
 * The filters table's writes. Each one establishes who is asking, checks the
 * input against the same schema the form checks it against, and hands the
 * service a parsed value; the service decides whether this person may.
 */

import { z } from "zod";
import { isUuid } from "@/lib/uuid";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as filters from "@/lib/mailbox/filters";
import { requirePermission } from "@/lib/session";
import { MailRuleError } from "@/lib/mailbox/rules";
import type { NamespaceKey } from "@/lib/i18n/types";
import { getTranslations } from "@/lib/i18n/request";
import { MailAccessError } from "@/lib/mailbox/access";
import { MailLabelNameTaken } from "@/lib/mailbox/labels";
import { mailRefusalText } from "@/lib/mailbox/refusal-text";
import { OrgMailboxError } from "@/lib/mailbox/org-mailboxes";

type MailErrorKey = Extract<NamespaceKey<"mail">, `errors.${string}`>;

const RULES_PATH = "/mail/settings/rules";

async function actor(): Promise<{ id: string; isAdmin: boolean }> {
    const user = await requirePermission("mail.use");
    return { id: user.id, isAdmin: user.isAdmin };
}

/** A refusal the reader can act on, in their language; anything else is
 *  logged and replaced by the fallback, because it names internals. */
async function failure(caught: unknown, fallback: MailErrorKey): Promise<{ error: string }> {
    const t = await getTranslations("mail");
    if (
        caught instanceof MailRuleError ||
        caught instanceof MailAccessError ||
        caught instanceof OrgMailboxError ||
        caught instanceof MailLabelNameTaken
    ) {
        console.warn("polaris: a mail filter action was refused:", caught.name, caught.message);
        return { error: mailRefusalText(t, caught.message) };
    }
    console.error("polaris: a mail filter action failed:", caught);
    return { error: t(fallback) };
}

/** Every complaint of a refused parse, at the path it is about, translated. */
async function refusedInput(error: z.ZodError, fallback: MailErrorKey, strip?: string) {
    const t = await getTranslations("mail");
    const first = error.issues[0];
    return {
        error: first?.message ? mailRefusalText(t, first.message) : t(fallback),
        issues: error.issues.map((issue) => ({
            // The editor's paths start at the filter, not at the envelope.
            path: strip && issue.path[0] === strip ? issue.path.slice(1) : issue.path,
            message: mailRefusalText(t, issue.message)
        }))
    };
}

function refresh(): void {
    revalidatePath(RULES_PATH);
}

/** Save a filter with its scope, new (`id` null) or in place. */
export async function saveFilterAction(id: string | null, input: unknown) {
    const who = await actor();
    if (id !== null && !isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleSave") };
    const parsed = core.mailFilterSaveSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error, "errors.checkRule", "filter");
    try {
        const saved = await filters.saveMailFilter(who, id, parsed.data);
        refresh();
        return saved;
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

export async function setFilterEnabledAction(id: string, enabled: unknown) {
    const who = await actor();
    if (!isUuid(id) || typeof enabled !== "boolean")
        return { error: (await getTranslations("mail"))("errors.ruleSave") };
    try {
        await filters.setMailFilterEnabled(who, id, enabled);
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

export async function duplicateFilterAction(id: string, name: unknown) {
    const who = await actor();
    if (!isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleSave") };
    const parsed = core.mailFilterSchema.shape.name.safeParse(name);
    if (!parsed.success) return refusedInput(parsed.error, "errors.checkRule");
    try {
        const copy = await filters.duplicateMailFilter(who, id, parsed.data);
        refresh();
        return { id: copy };
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

export async function deleteFilterAction(id: string) {
    const who = await actor();
    if (!isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleRemove") };
    try {
        await filters.deleteMailFilter(who, id);
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.ruleRemove");
    }
}

const reorderSchema = z.object({
    owner: core.mailFilterOwnerSchema,
    ids: z.array(z.string().uuid()).max(core.MAIL_FILTER_OWNER_LIMIT)
});

/** Put one owner's filters in this order: the order they run in. */
export async function reorderFiltersAction(input: unknown) {
    const who = await actor();
    const parsed = reorderSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("mail"))("errors.orderSave") };
    try {
        await filters.reorderMailFilters(who, parsed.data.owner, parsed.data.ids);
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.orderSave");
    }
}

/** Run a filter over the mail already in the inboxes it applies to. */
export async function runFilterAction(id: string) {
    const who = await actor();
    if (!isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleSave") };
    try {
        await filters.runMailFilterOverInbox(who, id);
        return {};
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

const exportSchema = z.array(z.string().uuid()).min(1).max(core.MAIL_FILTER_OWNER_LIMIT * 4);

/** The chosen filters as a filters file. */
export async function exportFiltersAction(ids: unknown) {
    const who = await actor();
    const parsed = exportSchema.safeParse(ids);
    if (!parsed.success) return { error: (await getTranslations("mail"))("errors.checkRule") };
    try {
        return { file: await filters.exportMailFilters(who, parsed.data) };
    } catch (caught) {
        return failure(caught, "errors.checkRule");
    }
}

/** Add the filters of a file, as confirmed on the preview. */
export async function importFiltersAction(input: unknown) {
    const who = await actor();
    const parsed = core.mailFilterImportSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error, "errors.checkRule");
    try {
        const result = await filters.importMailFilters(who, parsed.data);
        refresh();
        return { result: await translatedResult(result) };
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

const acceptSchema = core.mailFilterImportSchema.omit({ file: true });

/** Take a copy of a filter shared with this person into their own. */
export async function acceptSharedFilterAction(id: string, input: unknown) {
    const who = await actor();
    if (!isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleSave") };
    const parsed = acceptSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error, "errors.checkRule");
    try {
        const result = await filters.acceptSharedMailFilter(who, id, parsed.data);
        refresh();
        return { result: await translatedResult(result) };
    } catch (caught) {
        return failure(caught, "errors.ruleSave");
    }
}

export async function dismissSharedFilterAction(id: string): Promise<{ error?: string }> {
    const who = await actor();
    if (!isUuid(id)) return { error: (await getTranslations("mail"))("errors.ruleRemove") };
    try {
        await filters.dismissSharedMailFilter(who, id);
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.ruleRemove");
    }
}

async function translatedResult(result: filters.MailFilterImportResult): Promise<filters.MailFilterImportResult> {
    const t = await getTranslations("mail");
    return {
        created: result.created,
        skipped: result.skipped.map((one) => ({ name: one.name, reason: mailRefusalText(t, one.reason) }))
    };
}
