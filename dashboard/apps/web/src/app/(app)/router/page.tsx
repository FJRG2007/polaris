/**
 * Router (/router): what this network runs on - the routers, internet lines,
 * networks and access points added under Network equipment, and the Linux
 * machines acting as routers. An administrator's: it decides what every device
 * can reach.
 */

import { redirect } from "next/navigation";
import { requireAdmin, requireUser } from "@/lib/session";
import { connectivityReach } from "@/lib/connectivity/access";
import { firstEquipmentList } from "./first-list";
import { OverviewSection } from "./overview-view";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RouterPage({
    searchParams
}: {
    searchParams: Promise<{ host?: string | string[] }>;
}) {
    // Somebody given only the connectivity record lands on it from the app's own address.
    if ((await connectivityReach(await requireUser())) === "shared")
        redirect("/router/connectivity");
    await requireAdmin();
    // The Linux machine's screen used to be here: a link to one machine (`?host=`) lands on it.
    const { host } = await searchParams;
    if (typeof host === "string" && UUID.test(host))
        redirect(`/router/linux?host=${encodeURIComponent(host)}`);
    return <OverviewSection initial={await firstEquipmentList()} />;
}
