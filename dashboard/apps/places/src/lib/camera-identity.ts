/**
 * Whether a camera that presents a new certificate is still the camera Polaris
 * was connected to, and writing it down when its certificate is taken anew.
 *
 * Two proofs are asked for, and both must hold. Here: the hardware address the
 * network answers with at the camera's address is the one recorded for it. In
 * the sign-in that follows (`mutualOnly`): the camera shows it holds the
 * password, which a unit merely borrowing the address cannot. A hardware
 * address alone can be forged, and on its own never re-pins.
 *
 * Server-only.
 */

import { isIPv4 } from "node:net";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { sameMac } from "./address-follow";
import { macsAt } from "./integrations/mac-locate";

/** Whether the recorded hardware address is the one answering now. False where
 *  it cannot be told: no address recorded, a camera behind another server, or a
 *  neighbor table this server cannot read. */
export async function sameHardware(installedAppId: string, cameraId: string): Promise<boolean> {
    try {
        const row = await prisma.camera.findFirst({
            where: { id: cameraId, installedAppId },
            select: { address: true, hardwareAddress: true, reachVia: true }
        });
        const address = row?.address.trim() ?? "";
        if (!row?.hardwareAddress || row.reachVia !== "direct" || !isIPv4(address)) return false;
        return sameMac((await macsAt([address])).get(address), row.hardwareAddress);
    } catch (error) {
        console.warn("[places] could not check a camera's hardware address", (error as Error).name);
        return false;
    }
}

/**
 * Store the new certificate in place of the old, and say so in the camera's
 * events and the audit log. Only the call that replaces the old one writes the
 * event, so two sign-ins at once report it once.
 */
export async function repin(cameraId: string, before: string, after: string): Promise<void> {
    const { count } = await prisma.camera.updateMany({
        where: { id: cameraId, controlPin: before },
        data: { controlPin: after }
    });
    if (count === 0) return;
    await prisma.cameraEvent
        .create({ data: { cameraId, kind: "certificate" } })
        .catch((error: Error) =>
            console.warn("[places] could not log a new certificate", error.name)
        );
    await host.auditService
        .recordAudit({
            actorId: null,
            action: "places.camera.certificate-repinned",
            targetType: "camera",
            targetId: cameraId,
            metadata: { from: before, to: after }
        })
        .catch(() => undefined);
}
