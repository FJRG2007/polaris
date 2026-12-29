import { redirect } from "next/navigation";
import { MonitorDetail } from "../monitor-detail";
import { monitorAccess } from "@/lib/monitors/access";

export const dynamic = "force-dynamic";

export default async function MonitorPage({ params }: { params: Promise<{ id: string }> }) {
    const access = await monitorAccess();
    if (!access.viewer && access.pages.length === 0) redirect("/");
    const { id } = await params;
    return <MonitorDetail id={id} />;
}
