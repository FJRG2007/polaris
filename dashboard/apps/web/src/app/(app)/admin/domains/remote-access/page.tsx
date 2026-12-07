/**
 * Remote access (/admin/domains/remote-access): every way in from outside that is
 * not a forwarded port - Polaris Cloud, the relay, a Cloudflare tunnel, Tailscale - and the carrier
 * NAT check that decides whether one is needed. Admin-only.
 *
 * Awaits nothing but the admin check: each card reads its own state, after the first paint.
 */

import { Suspense } from "react";
import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { TailscaleCard } from "@/app/(app)/admin/domains/tailscale-card";
import { BackupAccessCard } from "@/app/(app)/admin/domains/backup-access-card";
import { CloudCard } from "@/app/(app)/admin/domains/cloud-card";

export const dynamic = "force-dynamic";

export default async function RemoteAccessPage() {
    await requireAdmin();
    const t = await getTranslations("admin");

    return (
        <div className="mx-auto flex w-full max-w-7xl flex-col">
            <PageHeader
                title={t("domains.pages.remoteAccess.title")}
                description={t("domains.pages.remoteAccess.description")}
            />
            <div className="flex w-full flex-col gap-6">
                {/* Reads the ?cloud= outcome the approval page sends back with. */}
                <Suspense fallback={null}>
                    <CloudCard />
                </Suspense>
                <BackupAccessCard />
                <TailscaleCard />
            </div>
        </div>
    );
}
