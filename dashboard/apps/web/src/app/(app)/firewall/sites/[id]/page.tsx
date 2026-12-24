import { loadSite } from "../load-site";
import { redirect } from "next/navigation";
import { siteProgress } from "@/lib/firewall/protected-site";

export const dynamic = "force-dynamic";

/** A site opens on the step it is at, or on its traffic once it is live. */
export default async function SitePage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const { site } = await loadSite(id);
    const progress = siteProgress(site);
    if (progress.state === "live") {
        redirect(`/firewall/sites/${site.id}/traffic`);
    } else {
        redirect(`/firewall/sites/${site.id}/${progress.current}`);
    }
}
