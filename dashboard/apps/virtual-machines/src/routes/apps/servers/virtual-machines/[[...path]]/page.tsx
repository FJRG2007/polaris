/**
 * Virtual machines: one page, `/apps/servers/virtual-machines`, filed into the Servers
 * rail by the app's manifest. The server checks the permission and hands over
 * the frame; the screen reads connections and machines in the browser.
 */

import { notFound } from "next/navigation";
import { requireUse } from "../../../../../lib/service";
import { MachinesScreen } from "../../../../../screens/machines-screen";

export const dynamic = "force-dynamic";

export default async function VirtualMachinesPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
    await requireUse();
    const path = (await params).path;
    if (path !== undefined && (Array.isArray(path) ? path.length > 0 : path !== "")) notFound();
    const connection = (await searchParams)?.connection;
    const initial = typeof connection === "string" && /^[0-9a-f-]{36}$/.test(connection) ? connection : undefined;
    return <MachinesScreen initialConnection={initial} />;
}
