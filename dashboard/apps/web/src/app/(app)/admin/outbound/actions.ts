"use server";

/** Cutting off an outside name the dashboard connects to, and letting it back. */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { setCutOff } from "@/lib/outbound/service";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";

const inputSchema = z.object({ host: z.string().min(1).max(253), blocked: z.boolean() });

export async function setCutOffAction(input: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success || !(await setCutOff(parsed.data.host, parsed.data.blocked)))
        return { error: (await getTranslations("admin"))("outbound.saveFailed") };
    await recordAudit({
        actorId: admin.id,
        action: parsed.data.blocked ? "outbound.block" : "outbound.allow",
        targetType: "instance",
        metadata: { host: parsed.data.host }
    });
    return {};
}
