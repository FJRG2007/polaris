/**
 * Tuya over a developer project in their cloud, translated into the words Places
 * uses.
 *
 * The second way into a Tuya account, for somebody who already has a project in
 * the Tuya IoT console or wants one. The first is `tuya-app`, which signs in with
 * the app the devices are already in. Both hand back the same devices in the
 * same shape, so what that shape means - which category is which kind, and a
 * switch being a data point rather than a device - lives in `tuya-vocabulary`
 * and not here.
 *
 * Server-only.
 */

import { HomeError } from "../home-error";
import * as tuya from "../integrations/tuya-api";
import * as local from "./tuya-local";
import { DriverError, type Credentials, type DeviceDriver } from "./contract";
import {
    tuyaActionFor,
    tuyaBatch,
    tuyaSnapshots,
    tuyaSpecsFor,
    tuyaSpeaking,
    tuyaUnit
} from "./tuya-vocabulary";

export const TUYA_CLOUD = "tuya-cloud";

function credentialsOf(credentials: Credentials): tuya.TuyaCredentials {
    const accessId = credentials.accessId;
    const accessSecret = credentials.accessSecret;
    if (!accessId || !accessSecret) throw new HomeError("That connection is missing its keys");
    return { accessId, accessSecret, region: credentials.region || "eu" };
}

export const tuyaCloudDriver: DeviceDriver = {
    connection: TUYA_CLOUD,

    /**
     * Whether the keys work, and whether the project can actually see anything.
     *
     * Both, because they are different mistakes with the same symptom. Keys that
     * are refused are a typo or a revoked secret; keys that work and list nothing
     * are a project the app account was never linked to, which is the single most
     * common way this is set up wrong - and the screen has to be able to tell
     * somebody which of the two they have.
     */
    async verify(credentials) {
        await tuyaSpeaking(() => tuya.listTuyaDevices(credentialsOf(credentials)));
    },

    async renew(credentials) {
        return local.tuyaLocalRenewal(accountOf(credentials), credentials);
    },

    async list(credentials) {
        const keys = credentialsOf(credentials);
        const source = {
            dpMap: async (id: string) => local.dpMapOf(await tuya.tuyaDpSpecification(keys, id))
        };
        let cloud: tuya.TuyaDevice[] | null;
        let offline: DriverError | null = null;
        let listed = false;
        try {
            cloud = local.tuyaRecentList<tuya.TuyaDevice>(accountOf(credentials));
            if (!cloud) {
                cloud = await tuyaSpeaking(() => tuya.listTuyaDevices(keys));
                listed = true;
            }
        } catch (caught) {
            // With the internet down, or Tuya's cloud refusing the account, the
            // devices on this network still answer: the last list, read from
            // each of them.
            if (!(caught instanceof DriverError)) throw caught;
            cloud = null;
            offline = caught;
        }
        const read = await local.tuyaLocalRead(accountOf(credentials), credentials, cloud, source);
        if (!read) throw offline;
        if (listed) local.tuyaListed(accountOf(credentials));
        const snapshots = await tuyaSpeaking(async () => {
            const specs = cloud
                ? await tuyaSpecsFor(read.devices, (id) => tuya.tuyaSpecification(keys, id))
                : new Map();
            return tuyaSnapshots(read.devices, specs, read.reach);
        });
        // Only a cloud that could not be reached leaves the account as it was;
        // a refusal is still the account's to show, with what was read here.
        if (offline && offline.kind !== "unreachable")
            throw new DriverError(offline.message, offline.kind, snapshots);
        return snapshots;
    },

    /** The devices on this network, each over its own connection. A developer
     *  project's cloud push needs its Message Service switched on by hand, so
     *  a device only the cloud reaches is polled. */
    listen: (credentials, changed, signal, live) => {
        const account = accountOf(credentials);
        return local.tuyaLocalListen(
            account,
            credentials,
            () => changed([]),
            () => live(local.tuyaPushed(account)),
            signal
        );
    },

    batching: {
        unit: tuyaUnit,
        async send(credentials, writes) {
            const keys = credentialsOf(credentials);
            const account = accountOf(credentials);
            return tuyaBatch(
                writes,
                (write) =>
                    tuyaActionFor(
                        write.device,
                        write.action,
                        write.command,
                        (id) => tuya.tuyaSpecification(keys, id),
                        (id) => local.tuyaLocalStatus(account, credentials, id)
                    ),
                async (deviceId, commands) => {
                    if (await local.tuyaLocalAct(account, credentials, deviceId, commands)) return;
                    await tuya.tuyaCommand(keys, deviceId, commands);
                }
            );
        }
    },

    async act(credentials, device, action, command) {
        const keys = credentialsOf(credentials);
        await tuyaSpeaking(async () => {
            const { deviceId, commands } = await tuyaActionFor(
                device,
                action,
                command,
                (id) => tuya.tuyaSpecification(keys, id),
                (id) => local.tuyaLocalStatus(accountOf(credentials), credentials, id)
            );
            if (await local.tuyaLocalAct(accountOf(credentials), credentials, deviceId, commands))
                return;
            await tuya.tuyaCommand(keys, deviceId, commands);
        });
    },

    async forget(credentials) {
        local.forgetTuyaLocal(accountOf(credentials));
    }
};

/** Which account a set of credentials is, for the keys and places kept. */
function accountOf(credentials: Credentials): string {
    return `${TUYA_CLOUD}:${credentials.accessId ?? ""}`;
}
