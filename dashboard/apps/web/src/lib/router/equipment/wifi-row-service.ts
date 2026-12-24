/**
 * What a Wi-Fi row does that is not a change of the plan: sending everyone on a
 * network away so they join again, and telling which networks the operator is on.
 * Only the network's own Wi-Fi record on the controller is touched, so no other
 * network is interrupted.
 */

import { z } from "zod";
import { isHostOf } from "@/lib/vpn/networks";
import type { Transport } from "./transport";
import { clientIp } from "@/lib/request-context";
import { UnifiError } from "./unifi";
import { holdingRouter, readUnifiMap, storedPlan } from "./network-service";
import { controllerOf, EquipmentRefusal, findEquipment, storedEquipment } from "./service";

const refSchema = z.object({ routerId: z.string().uuid(), networkId: z.string().regex(/^[a-z0-9]{1,12}$/) });

/**
 * Drops the devices joined to one Wi-Fi network by switching its record off and on
 * again on every controller that has it; they rejoin by themselves. Refused for a
 * network that is switched off, since switching it on again would broadcast it.
 */
export async function disconnectWifiNetwork(input: unknown, transport?: Transport): Promise<number> {
    const { routerId, networkId } = refSchema.parse(input);
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    const network = (await storedPlan(stored.id)).networks.find((one) => one.id === networkId);
    if (!network?.wifi) throw new EquipmentRefusal("missing");
    if (!network.wifi.enabled) throw new EquipmentRefusal("rejected", "the network is switched off");
    return holdingRouter(stored.id, async () => {
        let dropped = 0;
        const controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
        for (const controller of controllers) {
            const wlan = (await readUnifiMap(stored.id, controller.id))[networkId]?.wlan;
            if (!wlan) continue;
            const unifi = controllerOf(controller, transport);
            try {
                await unifi.update("wlanconf", wlan, { enabled: false });
            } finally {
                // Whatever happened to the first call, the network is never left off.
                await unifi.update("wlanconf", wlan, { enabled: true }).catch((error: unknown) => {
                    if (!(error instanceof UnifiError)) throw error;
                    console.error("polaris: a Wi-Fi network could not be switched back on:", error);
                });
            }
            dropped += 1;
        }
        if (dropped === 0) throw new EquipmentRefusal("rejected", "no controller has this network");
        return dropped;
    });
}

/** The ids of the router's networks the request comes from: where the operator is connected. */
export async function networksOfCaller(routerId: string): Promise<string[]> {
    const stored = await findEquipment(z.string().uuid().parse(routerId));
    const ip = await clientIp().catch(() => undefined);
    if (!ip || stored.kind !== "routeros") return [];
    return (await storedPlan(stored.id)).networks
        .filter((one) => isHostOf(one.cidr, ip))
        .map((one) => one.id);
}
