"use server";

/**
 * Saving the person's model-quality settings from Polar's settings: prompt
 * compression and their Fusion panels. A panel may only name models the
 * person can use now, the same list the picker offers. Somebody viewing as
 * another account reads, and never writes.
 */

import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { polarAccessFor } from "@/lib/polar/access";
import { polarModelOptions } from "@/lib/polar/models";
import { getTranslations } from "@/lib/i18n/request";
import { saveQualitySettings } from "@/lib/polar/quality/settings";
import { qualitySettingsSchema, type QualitySettings } from "@/lib/polar/quality/settings-shared";

type Result = { ok: true; value: QualitySettings } | { ok: false; error: string };

export async function saveQuality(input: unknown): Promise<Result> {
    const t = await getTranslations("polar");
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    if (!access.use) return { ok: false, error: t("gatewayQuality.errors.noAccess") };
    if (user.viewingAs) return { ok: false, error: t("gatewayQuality.errors.viewingAs") };
    if (!(await rateLimit(`polar-quality-save:${user.id}`, 30, 60_000)).ok) {
        return { ok: false, error: t("gatewayQuality.errors.rateLimited") };
    }
    const parsed = qualitySettingsSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: t("gatewayQuality.errors.invalid") };
    const options = await polarModelOptions(user.id, access);
    const usable = new Set(options.flatMap((provider) => provider.models.map((model) => `${model.provider}/${model.model}`)));
    const named = parsed.data.presets.flatMap((preset) => [...preset.panel, ...(preset.judge ? [preset.judge] : [])]);
    if (named.some((member) => !usable.has(`${member.provider}/${member.model}`))) {
        return { ok: false, error: t("gatewayQuality.errors.unknownModel") };
    }
    const saved = await saveQualitySettings(user.id, parsed.data);
    if ("problem" in saved) return { ok: false, error: t("gatewayQuality.errors.invalid") };
    return { ok: true, value: saved };
}
