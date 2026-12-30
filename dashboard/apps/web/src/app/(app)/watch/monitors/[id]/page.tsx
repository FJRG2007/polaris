import { MonitorDetail } from "../monitor-detail";
import { requireMonitorPage } from "@/lib/monitors/access";

export const dynamic = "force-dynamic";

export default async function MonitorPage({ params }: { params: Promise<{ id: string }> }) {
    await requireMonitorPage();
    const { id } = await params;
    return <MonitorDetail id={id} />;
}
