import { requirePermission } from "@/lib/session";
import { loadSite } from "@/app/(app)/firewall/sites/load-site";
import { SiteFrame } from "@/app/(app)/firewall/sites/site-frame";
import { ProtectionsEditor } from "@/app/(app)/firewall/protections/protections-editor";

export const dynamic = "force-dynamic";

/** The same protections a deployed service has, on the site's own scope. */
export default async function SiteProtectionsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const { site } = await loadSite(id);
    await requirePermission("deploy.manage");
    return (
        <SiteFrame site={site} tab="protections">
            <ProtectionsEditor
                key={site.id}
                scopeType="site"
                scopeId={site.id}
                rulesHref={`/firewall/sites/${site.id}/rules`}
            />
        </SiteFrame>
    );
}
