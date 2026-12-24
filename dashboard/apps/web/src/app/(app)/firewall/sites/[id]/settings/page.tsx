import { loadSite } from "@/app/(app)/firewall/sites/load-site";
import { SiteFrame } from "@/app/(app)/firewall/sites/site-frame";
import { SiteSettings } from "@/app/(app)/firewall/sites/site-settings";
import { getTranslations } from "@/lib/i18n/request";
import type { MinTls, TlsMode } from "@/lib/firewall/protected-site";

export const dynamic = "force-dynamic";

export default async function SiteSettingsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const { site } = await loadSite(id);
    const t = await getTranslations("firewall");
    return (
        <SiteFrame site={site} tab="settings">
            <h2 className="text-sm font-semibold">{t("sites.settings.title")}</h2>
            <SiteSettings
                site={{
                    id: site.id,
                    hostname: site.hostname,
                    originUrl: site.originUrl,
                    mode: site.mode === "tunnel" ? "tunnel" : "dns",
                    tlsMode: site.tlsMode as TlsMode,
                    minTls: site.minTls as MinTls,
                    enabled: site.enabled
                }}
            />
        </SiteFrame>
    );
}
