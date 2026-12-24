import { renderAnalyticsPage, type AnalyticsSearch } from "../analytics-page";

export const dynamic = "force-dynamic";

/** Analytics, heatmaps: see `../analytics-page` for what every section resolves first. */
export default async function AnalyticsHeatmapsPage({ searchParams }: { searchParams: Promise<AnalyticsSearch> }) {
    return renderAnalyticsPage(searchParams, "heatmaps");
}
