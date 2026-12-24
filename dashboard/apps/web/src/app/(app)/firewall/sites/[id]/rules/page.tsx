import { loadSite } from "@/app/(app)/firewall/sites/load-site";
import { SiteFrame } from "@/app/(app)/firewall/sites/site-frame";
import { requirePermission, userHasManage } from "@/lib/session";
import { WafEditor } from "@/app/(app)/firewall/waf-editor";
import { clientIp } from "@/lib/request-context";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

/** The same editor a deployed service's rules use, on the site's own scope. */
export default async function SiteRulesPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const { site } = await loadSite(id);
    const t = await getTranslations("firewall");
    const user = await requirePermission("deploy.manage");
    return (
        <SiteFrame site={site} tab="rules">
            <WafEditor
                key={site.id}
                scopeType="site"
                scopeId={site.id}
                description={t("describe.site", { label: site.hostname })}
                callerIp={(await clientIp()) ?? null}
                canOperate={await userHasManage(user, "system.manage")}
            />
        </SiteFrame>
    );
}
