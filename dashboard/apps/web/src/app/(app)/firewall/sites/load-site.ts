import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/session";
import { SiteRefusal, getSite, type SiteRow } from "@/lib/firewall/site-service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller and their site, or a 404: somebody else's id reads as no site at all. */
export async function loadSite(id: string): Promise<{ userId: string; site: SiteRow }> {
    const user = await requirePermission("deploy.manage");
    if (!UUID.test(id)) notFound();
    try {
        return { userId: user.id, site: await getSite(user.id, id) };
    } catch (caught) {
        if (caught instanceof SiteRefusal) notFound();
        throw caught;
    }
}
