/**
 * The Apple Developer account that signs the iPhone app (/admin/iphone).
 */

import { headers } from "next/headers";
import { PageHeader } from "@polaris/ui";
import { IphoneView } from "./iphone-view";
import { requireAdmin } from "@/lib/session";
import { publicAppUrl } from "@/lib/domain-service";
import { getTranslations } from "@/lib/i18n/request";
import { requestOrigin } from "@/lib/cli/distribution";
import { accountView } from "@/lib/ios-install/account";
import { secureOrigin } from "@/lib/ios-install/status";

export const dynamic = "force-dynamic";

export default async function IphonePage() {
    await requireAdmin();
    const t = await getTranslations("admin");
    const [account, here, published] = await Promise.all([
        accountView(),
        headers(),
        publicAppUrl().catch(() => null)
    ]);
    const secure = Boolean(secureOrigin(requestOrigin(here) ?? "") ?? secureOrigin(published ?? ""));

    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col">
            <PageHeader title={t("iphone.title")} description={t("iphone.description")} />
            <IphoneView account={account} secure={secure} />
        </div>
    );
}
