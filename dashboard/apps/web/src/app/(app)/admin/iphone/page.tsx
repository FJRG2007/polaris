/**
 * The Apple Developer account that signs the iPhone app (/admin/iphone).
 */

import { Suspense } from "react";
import { headers } from "next/headers";
import { PageHeader, Skeleton } from "@polaris/ui";
import { IphoneView } from "./iphone-view";
import { requireAdmin } from "@/lib/session";
import { publicAppUrl } from "@/lib/domain-service";
import { getTranslations } from "@/lib/i18n/request";
import { requestOrigin } from "@/lib/cli/distribution";
import { accountView } from "@/lib/ios-install/account";
import { secureOrigin } from "@/lib/ios-install/status";

export const dynamic = "force-dynamic";

/** The form and what has been made, once the account is read. */
async function Account() {
    const [account, here, published] = await Promise.all([
        accountView(),
        headers(),
        publicAppUrl().catch(() => null)
    ]);
    const secure = Boolean(secureOrigin(requestOrigin(here) ?? "") ?? secureOrigin(published ?? ""));
    return <IphoneView account={account} secure={secure} />;
}

export default async function IphonePage() {
    await requireAdmin();
    const t = await getTranslations("admin");

    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col">
            <PageHeader title={t("iphone.title")} description={t("iphone.description")} />
            <Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" />}>
                <Account />
            </Suspense>
        </div>
    );
}
