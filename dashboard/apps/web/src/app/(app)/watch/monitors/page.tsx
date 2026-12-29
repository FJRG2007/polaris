import { redirect } from "next/navigation";
import { MonitorsView } from "./monitors-view";
import { monitorAccess } from "@/lib/monitors/access";

export const dynamic = "force-dynamic";

/** Monitors: everything Polaris keeps dialing, and how each has held up. */
export default async function MonitorsPage() {
    const access = await monitorAccess();
    if (!access.viewer && access.pages.length === 0) redirect("/");
    return <MonitorsView />;
}
