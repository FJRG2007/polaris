/**
 * The devices screen's page read as a fake server answers it: every device on
 * one page, with the counts the screen is drawn from.
 */

import { deviceKind, type DeviceView } from "@polaris-app/places/src/lib/device-kinds";

export function pagedDevices(
    ask: unknown,
    devices: readonly DeviceView[],
    accounts: readonly unknown[] = [],
    favorites: readonly string[] = []
) {
    const { tab, occupied = [] } = ask as { tab: string | null; occupied?: string[] };
    const here = devices.filter((device) => !device.gone);
    const counts: Record<string, { devices: number; online: number }> = {};
    for (const device of here) {
        if (!device.accountId) continue;
        const count = (counts[device.accountId] ??= { devices: 0, online: 0 });
        count.devices += 1;
        if (device.online) count.online += 1;
    }
    const starred =
        occupied.includes("favorites") ||
        here.some((device) => favorites.includes(`device:${device.id}`));
    const room = here.find((device) => device.roomId)?.roomId ?? occupied[0];
    return {
        page: {
            items: [...here],
            next: null,
            tab: tab ?? (starred ? "favorites" : (room ?? "unassigned"))
        },
        summary: {
            total: here.length,
            kinds: [...new Set(here.map((device) => deviceKind(device.kind)))],
            unplaced: here.some((device) => device.placeId === null),
            gone: devices.filter((device) => device.gone),
            goneTotal: devices.filter((device) => device.gone).length,
            accounts: counts
        },
        accounts: [...accounts]
    };
}
