import { MonitorsView } from "./monitors-view";
import { requireMonitorPage } from "@/lib/monitors/access";

export const dynamic = "force-dynamic";

/** Monitors: everything Polaris keeps dialing, and how each has held up. */
export default async function MonitorsPage() {
    await requireMonitorPage();
    return <MonitorsView />;
}
