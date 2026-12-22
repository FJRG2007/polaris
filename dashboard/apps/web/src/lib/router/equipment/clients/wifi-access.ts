/**
 * What only the Wi-Fi controller can do to a device: drop it from the air, and keep
 * it from joining again. The router's own rules (`rules.ts`) decide what a device
 * reaches; these decide whether it is on the Wi-Fi at all.
 *
 * Every UniFi controller Polaris holds is asked, since nothing on the router says
 * which one a device is on. A device a controller has never seen is refused by it,
 * which is an answer ("not here"), not a failure.
 *
 * Server-only.
 */

import { UnifiError } from "../unifi";
import type { Transport } from "../transport";
import { controllerOf, storedEquipment } from "../service";

/** Runs `ask` on every controller; `unknown` when it does not have the device. */
async function onControllers<T>(
    ask: (unifi: ReturnType<typeof controllerOf>) => Promise<T>,
    unknown: T,
    transport?: Transport
): Promise<PromiseSettledResult<T>[]> {
    const controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
    return Promise.allSettled(
        controllers.map(async (one) => {
            try {
                return await ask(controllerOf(one, transport));
            } catch (error) {
                if (
                    error instanceof UnifiError &&
                    (error.code === "rejected" || error.code === "notFound")
                )
                    return unknown;
                throw error;
            }
        })
    );
}

/**
 * Drops the device from the Wi-Fi it is on; it may join again at once. False when no
 * controller has it on the air, which is a cabled device or an access point that is
 * not under a controller.
 */
export async function dropFromWifi(mac: string, transport?: Transport): Promise<boolean> {
    const answers = await onControllers(
        async (unifi) => {
            if (!(await unifi.isOnWifi(mac))) return false;
            await unifi.station("kick-sta", mac);
            return true;
        },
        false,
        transport
    );
    for (const one of answers)
        if (one.status === "rejected")
            console.error("polaris: a controller could not be asked to drop a device:", one.reason);
    return answers.some((one) => one.status === "fulfilled" && one.value);
}

/**
 * Refuses the device on every controller's Wi-Fi, or lets it join again. Throws the
 * first controller's failure: the caller decides whether that stops it.
 */
export async function refuseOnWifi(
    mac: string,
    refused: boolean,
    transport?: Transport
): Promise<void> {
    const answers = await onControllers(
        async (unifi) => {
            await unifi.station(refused ? "block-sta" : "unblock-sta", mac);
        },
        undefined,
        transport
    );
    const failed = answers.find((one) => one.status === "rejected");
    if (failed) throw failed.reason;
}
