/**
 * What opening a saved camera does before the relay is asked for its video: a
 * battery Tapo is woken, its hardware address is recorded from its discovery
 * reply (the availability pass never dials it, so nothing else would), and one
 * that is silent at its stored address is looked for by that hardware address.
 *
 * Only for a camera this server reaches itself: one behind another server's
 * relay is on a network these packets do not reach.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { relocateCamera } from "./camera-addresses";
import type { RoutedCamera } from "./route-manager";
import { relayEndpoint, relayServerFor } from "./relay";
import { canonicalMac, sameMac } from "./address-follow";
import { sleepsOnLan, wakeOnLan } from "./camera-lan-wake";

/** Never throws: a wake that did not work leaves the open to say why. */
export async function wakeForViewing(installedAppId: string, camera: RoutedCamera): Promise<void> {
    if (!sleepsOnLan(camera) || camera.reachVia !== "direct") return;
    const server = relayServerFor(camera.reachVia, camera.activeRoute);
    if (server !== "local") return;
    try {
        const row = await prisma.camera.findFirst({
            where: { id: camera.id, installedAppId },
            select: { address: true, hardwareAddress: true, rtspPort: true, onvifPort: true }
        });
        if (!row) return;
        const address = row.address.trim();
        const { awake, beacon } = await wakeOnLan(address);
        const stored = canonicalMac(row.hardwareAddress);
        const seen = canonicalMac(beacon?.mac);
        if (seen && !stored) {
            // Matched on the address too: one edited while the wake ran is
            // another unit, and this MAC is not its own.
            await prisma.camera.updateMany({
                where: { id: camera.id, address: row.address, hardwareAddress: null },
                data: { hardwareAddress: seen }
            });
            return;
        }
        // Move on only when nothing is there, or another unit holds the address.
        const elsewhere = seen ? !sameMac(seen, stored) : !awake;
        if (!stored || !elsewhere) return;
        const endpoint = await relayEndpoint(server);
        if (!endpoint) return;
        const moved = await relocateCamera(endpoint, {
            id: camera.id,
            installedAppId,
            address,
            hardwareAddress: stored,
            rtspPort: row.rtspPort,
            onvifPort: row.onvifPort,
            reachVia: camera.reachVia,
            vendor: camera.vendor,
            power: camera.power,
            enabled: camera.enabled,
            privacy: camera.privacy
        });
        if (moved) await wakeOnLan(moved);
    } catch (error) {
        console.warn("[places] could not wake a camera", (error as Error).name);
    }
}
