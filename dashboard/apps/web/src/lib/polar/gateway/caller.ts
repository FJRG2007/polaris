/**
 * Who is calling a gateway server action: signed in, allowed to use Polar, and
 * not viewing as somebody else when the call writes. Shared by the actions in
 * Polar settings and in Account > API keys, so both refuse the same way.
 */

import { requireUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceTranslator } from "@/lib/i18n/types";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type Who =
    | { error: string }
    | { user: Awaited<ReturnType<typeof requireUser>>; t: NamespaceTranslator<"polar"> };

export async function gatewayCaller(write: boolean): Promise<Who> {
    const t = await getTranslations("polar");
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    if (!access.use) return { error: t("gatewayApi.errors.noAccess") };
    if (write && user.viewingAs) return { error: t("gatewayApi.errors.viewingAs") };
    return { user, t };
}
