/**
 * Polaris Cloud (/admin/cloud): the server's link to Polaris Cloud and the free
 * onpolaris.app address it brings. Its own Management entry rather than a card
 * under Remote access, so a new server finds it without knowing to look there.
 * Admin-only.
 *
 * Awaits nothing but the admin check: the card reads its own state, after the
 * first paint.
 */

import { Suspense } from "react";
import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { CloudCard } from "@/app/(app)/admin/domains/cloud-card";

export const dynamic = "force-dynamic";

export default async function PolarisCloudPage() {
    await requireAdmin();
    const t = await getTranslations("admin");

    return (
        <div className="mx-auto flex w-full max-w-7xl flex-col">
            <PageHeader
                title={t("domains.pages.cloud.title")}
                description={t("domains.pages.cloud.description")}
            />
            {/* Reads the ?cloud= outcome the approval page sends back with. */}
            <Suspense fallback={null}>
                <CloudCard />
            </Suspense>
        </div>
    );
}
