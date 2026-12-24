import { VisitorsView } from "./visitors-view";
import { requireAnalyticsReader } from "../reader";
import { siteFromSearch, type VisitorsSearch } from "./site-from-search";

export const dynamic = "force-dynamic";

/** Analytics, visitors: the people a site knows. The shell draws at once; the list arrives into it. */
export default async function AnalyticsVisitorsPage({ searchParams }: { searchParams: Promise<VisitorsSearch> }) {
    await requireAnalyticsReader();
    const { scope, siteId } = await siteFromSearch(searchParams);
    return <VisitorsView scope={scope} siteId={siteId} />;
}
