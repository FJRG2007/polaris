/**
 * Router > Clients (/router/clients): every device on a MikroTik router's
 * networks, live, with where it is connected and when it was last seen.
 */

import { requireAdmin } from "@/lib/session";
import { firstEquipmentList } from "../first-list";
import { ClientsSection } from "./clients-view";

export const dynamic = "force-dynamic";

export default async function ClientsPage() {
    await requireAdmin();
    return <ClientsSection initial={await firstEquipmentList()} />;
}
