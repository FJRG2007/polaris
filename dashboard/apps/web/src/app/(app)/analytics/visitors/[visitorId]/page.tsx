import { VisitorProfileView } from "../visitor-profile";
import { requireAnalyticsReader } from "../../reader";
import { siteFromSearch, type VisitorsSearch } from "../site-from-search";

export const dynamic = "force-dynamic";

/** One visitor of a site, whole. */
export default async function AnalyticsVisitorPage({
    params,
    searchParams
}: {
    params: Promise<{ visitorId: string }>;
    searchParams: Promise<VisitorsSearch>;
}) {
    await requireAnalyticsReader();
    const [{ scope, siteId }, { visitorId }] = await Promise.all([siteFromSearch(searchParams), params]);
    return <VisitorProfileView scope={scope} siteId={siteId} visitorId={visitorId} />;
}
