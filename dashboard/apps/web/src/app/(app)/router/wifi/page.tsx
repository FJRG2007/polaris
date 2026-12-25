/**
 * Router > Wi-Fi (/router/wifi): every Wi-Fi network of a MikroTik router's
 * plan, searched and cut like any list, each opening its edit dialog.
 */

import { WifiSection } from "./wifi-view";
import { requireAdmin } from "@/lib/session";
import { firstEquipmentList } from "../first-list";

export const dynamic = "force-dynamic";

export default async function WifiPage() {
    await requireAdmin();
    return <WifiSection initial={await firstEquipmentList()} />;
}
