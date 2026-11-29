"use server";

/**
 * The sign-in check an administrator picks (lib/captcha, docs/auth-captcha.md).
 *
 * Keys are tested against the provider from here before anything is saved, so a
 * typo never reaches the sign-in page; Save runs the same test again rather than
 * trusting that the screen pressed Test first.
 */

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import {
    captchaConfigInput,
    forgetCaptchaConfig,
    getCaptchaConfig,
    POW_CONFIG,
    saveCaptchaConfig,
    testCaptchaKeys,
    type CaptchaConfig
} from "@/lib/captcha/providers";

type Outcome = { ok: string } | { error: string };
type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** The configuration the input describes, with the stored secret when the field was left empty. */
async function resolve(input: unknown, t: Translate): Promise<CaptchaConfig | { error: string }> {
    const parsed = captchaConfigInput.safeParse(input);
    if (!parsed.success) return { error: t("security.captcha.errors.checkForm") };
    const chosen = parsed.data;
    if (chosen.provider === "pow") return POW_CONFIG;
    forgetCaptchaConfig();
    const current = await getCaptchaConfig();
    const secret = chosen.secret ?? (current.provider === chosen.provider ? current.secret : null);
    if (!secret) return { error: t("security.captcha.errors.secretRequired") };
    return {
        provider: chosen.provider,
        siteKey: chosen.siteKey,
        projectId: chosen.provider === "recaptcha-enterprise" ? chosen.projectId : null,
        secret
    };
}

async function tested(config: CaptchaConfig, t: Translate): Promise<string | null> {
    const result = await testCaptchaKeys(config);
    if (result === "ok") return null;
    return t(result === "unreachable" ? "security.captcha.errors.unreachable" : "security.captcha.errors.badSecret");
}

/** Ask the provider whether these keys work, without saving them. */
export async function testCaptchaAction(input: unknown): Promise<Outcome> {
    await requireAdmin();
    const t = await getTranslations("admin");
    const config = await resolve(input, t);
    if ("error" in config) return config;
    const refused = await tested(config, t);
    return refused ? { error: refused } : { ok: t("security.captcha.testPassed") };
}

/** Save the chosen check, once the provider has accepted its keys. */
export async function saveCaptchaAction(input: unknown): Promise<Outcome> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const config = await resolve(input, t);
    if ("error" in config) return config;
    const refused = await tested(config, t);
    if (refused) return { error: refused };
    await saveCaptchaConfig(config);
    await recordAudit({
        actorId: admin.id,
        action: "instance.security.captcha.updated",
        // Never the secret: the provider and its public keys are enough to trace a change.
        metadata: { provider: config.provider, siteKey: config.siteKey, projectId: config.projectId }
    });
    revalidatePath("/admin/security");
    return { ok: t("security.saved") };
}
