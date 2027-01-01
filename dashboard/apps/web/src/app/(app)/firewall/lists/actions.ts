"use server";

/** Reading and changing the saved address lists. */

import { z } from "zod";
import * as lists from "@/lib/waf-lists";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { publishWafIntel } from "@/lib/waf-intel-service";
import { requirePermission, userHasManage } from "@/lib/session";
import { wafListSchema, type WafListInput, type WafListSummary } from "@/lib/waf-lists-schema";

async function reader(): Promise<lists.ListReader> {
    const user = await requirePermission("deploy.manage");
    return { id: user.id, operator: await userHasManage(user, "system.manage") };
}

const idSchema = z.string().uuid();

export async function getWafListsAction(): Promise<WafListSummary[]> {
    return lists.wafLists(await reader());
}

export async function getWafListNamesAction(): Promise<{ id: string; name: string }[]> {
    return lists.wafListNames(await reader());
}

export async function getWafListEntriesAction(id: string): Promise<{ entries?: string[]; error?: string }> {
    const who = await reader();
    const t = await getTranslations("firewall");
    const parsed = idSchema.safeParse(id);
    const entries = parsed.success ? await lists.wafListEntries(who, parsed.data) : null;
    return entries ? { entries } : { error: t("lists.errors.gone") };
}

export async function saveWafListAction(input: WafListInput): Promise<{ id?: string; error?: string }> {
    const who = await reader();
    const t = await getTranslations("firewall");
    const parsed = wafListSchema.safeParse(input);
    if (!parsed.success) return { error: t("lists.errors.save") };
    const saved = await lists.saveWafList(who, parsed.data);
    if ("refused" in saved) {
        return { error: t(saved.refused === "gone" ? "lists.errors.gone" : "lists.errors.nameTaken") };
    }
    await recordAudit({
        actorId: who.id,
        action: "deploy.waf.list.set",
        targetType: "waf-list",
        targetId: saved.id
    });
    await publishWafIntel();
    return { id: saved.id };
}

export async function deleteWafListAction(id: string): Promise<{ error?: string }> {
    const who = await reader();
    const t = await getTranslations("firewall");
    const parsed = idSchema.safeParse(id);
    const outcome = parsed.success ? await lists.deleteWafList(who, parsed.data) : "gone";
    if (outcome === "used") return { error: t("lists.errors.used") };
    if (outcome === "deleted") {
        await recordAudit({
            actorId: who.id,
            action: "deploy.waf.list.delete",
            targetType: "waf-list",
            targetId: id
        });
        await publishWafIntel();
    }
    return {};
}
