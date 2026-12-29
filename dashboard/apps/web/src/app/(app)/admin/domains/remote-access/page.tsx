/**
 * Remote access (/admin/domains/remote-access): every way in from outside that is
 * not a forwarded port - the relay, a Cloudflare tunnel, Tailscale - and the carrier
 * NAT check that decides whether one is needed. Polaris Cloud has its own
 * Management entry (/admin/cloud); this page links to it. Admin-only.
 *
 * Awaits nothing but the admin check: each card reads its own state, after the first paint.
 */

import Link from "next/link";
import { ChevronRight, Cloud } from "lucide-react";
import { cn, PageHeader, settingType } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { TailscaleCard } from "@/app/(app)/admin/domains/tailscale-card";
import { BackupAccessCard } from "@/app/(app)/admin/domains/backup-access-card";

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
                <Link
                    href="/admin/cloud"
                    className="group flex items-start gap-3 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary hover:bg-primary/5"
                >
                    <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary">
                        <Cloud className="size-5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn(settingType.body, "font-medium")}>
                            {t("domains.pages.cloud.title")}
                        </span>
                        <span className={settingType.hint}>
                            {t("domains.pages.remoteAccess.cloudLink.description")}
                        </span>
                    </span>
                    <span className={cn(settingType.hint, "flex shrink-0 items-center gap-1 self-center text-primary")}>
                        {t("domains.pages.remoteAccess.cloudLink.open")}
                        <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                    </span>
                </Link>
                <BackupAccessCard />
                <TailscaleCard />
            </div>
        </div>
    );
}
