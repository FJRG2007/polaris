/** The picker reads of the automation actions, answered from a fixture list. */

import * as auto from "@polaris-app/places/src/lib/automation-kinds";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { matchesFilter, type DeviceFilter } from "@polaris-app/places/src/lib/automation-device-filters";

export function fakeDeviceActions(
    devices: readonly DeviceView[],
    rooms: readonly { id: string; floorId?: string }[] = []
) {
    return {
        devicesByIdsAction: async (_placeId: string, ids: string[]) => ({
            devices: devices.filter((device) => ids.includes(device.id))
        }),
        searchAutomationDevicesAction: async (ask: {
            filter: DeviceFilter;
            kind?: string;
            query: string;
            exclude?: string[];
        }) => ({
            items: devices.filter(
                (device) =>
                    matchesFilter(device, ask.filter, ask.kind) &&
                    !ask.exclude?.includes(device.id) &&
                    device.name.toLowerCase().includes(ask.query.toLowerCase())
            ),
            next: null
        }),
        countAutomationTargetsAction: async (_placeId: string, block: auto.TargetBlock) => {
            const split = auto.targetBreakdown(block, { devices, rooms });
            return { count: split.ids.length, excluded: split.excluded.length };
        },
        automationTargetsAction: async () => ({ groups: [], samples: [] }),
        searchAutomationOptionsAction: async () => ({ items: [], next: null })
    };
}

export const EVERYTHING = { watchable: true, sensor: true, operable: true, mirrorable: true };
