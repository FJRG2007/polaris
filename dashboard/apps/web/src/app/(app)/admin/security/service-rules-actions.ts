"use server";

/** Management > Security, what services may do on the servers. Administrators only. */

import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import * as rules from "@/lib/deploy/service-rules";
import { loosens, serviceRulesSchema, type ServiceRules } from "@/lib/deploy/service-rules-schema";

export interface ServiceRulesState {
    readonly rules: ServiceRules;
    readonly breaking: Awaited<ReturnType<typeof rules.servicesBreaking>>;
}

export async function serviceRulesAction(): Promise<ServiceRulesState> {
    await requireAdmin();
    const current = await rules.readServiceRules();
    return { rules: current, breaking: await rules.servicesBreaking(current) };
}

export async function saveServiceRulesAction(
    input: unknown
): Promise<{ state?: ServiceRulesState; error?: string; stepUp?: boolean }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = serviceRulesSchema.safeParse(input);
    if (!parsed.success) return { error: t("serviceRules.invalid") };
    const before = await rules.readServiceRules();
    if (loosens(before, parsed.data)) {
        const unproved = await stepUpRefusal(admin, "lower-security");
        if (unproved) return unproved;
    }
    if (JSON.stringify(before) !== JSON.stringify(parsed.data)) {
        await rules.saveServiceRules(parsed.data);
        await recordAudit({
            actorId: admin.id,
            action: "deploy.rules.change",
            targetType: "instance",
            metadata: { ...parsed.data, registries: parsed.data.registries.join(", ") }
        });
    }
    return { state: { rules: parsed.data, breaking: await rules.servicesBreaking(parsed.data) } };
}
