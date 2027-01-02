"use server";

/**
 * The Apple Developer account that signs the iPhone app. Instance-wide and a
 * secret, so an administrator's: the key goes in and never comes back out.
 */

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { AppleApiError } from "@/lib/ios-install/apple-api";
import { accountInput, provision, removeAccount, saveAccount } from "@/lib/ios-install/account";

export async function saveAppleAccountAction(input: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = accountInput.safeParse(input);
    if (!parsed.success) return { error: t("iphone.errors.invalid") };
    try {
        await saveAccount(parsed.data);
    } catch (caught) {
        if (caught instanceof AppleApiError) return { error: t("iphone.errors.refused", { detail: caught.detail }) };
        return { error: t("iphone.errors.unreachable") };
    }
    await recordAudit({
        actorId: admin.id,
        action: "settings.ios-install.update",
        targetType: "setting",
        metadata: { keyId: parsed.data.keyId }
    });
    // Makes the certificate and the app identifier at once, so a problem with
    // the account shows here rather than on somebody's phone.
    await provision();
    revalidatePath("/admin/integrations");
    return {};
}

export async function checkAppleAccountAction(): Promise<void> {
    await requireAdmin();
    await provision();
    revalidatePath("/admin/integrations");
}

export async function removeAppleAccountAction(): Promise<void> {
    const admin = await requireAdmin();
    await removeAccount();
    await recordAudit({ actorId: admin.id, action: "settings.ios-install.remove", targetType: "setting" });
    revalidatePath("/admin/integrations");
}
