/**
 * Router > Network equipment (/router/equipment): a RouterOS router and the
 * UniFi controller behind the access points, added and watched from here.
 */

import { requireAdmin } from "@/lib/session";
import { firstEquipmentList } from "../first-list";
import { EquipmentSection } from "./equipment-view";

export const dynamic = "force-dynamic";

export default async function EquipmentPage() {
    await requireAdmin();
    return <EquipmentSection initial={await firstEquipmentList()} />;
}
