/**
 * The stored equipment list, for a Router page to render with: a settings read,
 * no device is asked. When it cannot be read the screen asks for it itself and
 * says why.
 */

import { listEquipment } from "@/lib/router/equipment/service";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";

export type EquipmentList = { items: EquipmentSummary[] };

export async function firstEquipmentList(): Promise<EquipmentList | undefined> {
    try {
        return { items: await listEquipment() };
    } catch (error) {
        console.error("polaris: the equipment list could not be read for the page:", error);
        return undefined;
    }
}
