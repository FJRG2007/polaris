/**
 * LG speakers found on the network, added by themselves.
 *
 * LG's ThinQ Connect API lists no audio product, so somebody who connects their
 * LG account never sees their speakers. A working LG ThinQ connection is the
 * sign that this house's LG equipment belongs here: every speaker answering on
 * the network is then connected as its own LG speaker. Each is added once, so
 * one that is removed stays removed.
 *
 * Server-only.
 */

import * as accounts from "./device-accounts";
import { LG_SPEAKER } from "./drivers/lg-speaker";

const THINQ = "lg-thinq";
const LOOK_AGAIN_MS = 30 * 60 * 1000;

const looked = new Map<string, number>();

/** Returns the ids of the connections it made. */
export async function adoptSpeakers(
    installedAppId: string,
    connected: readonly accounts.DeviceAccountView[]
): Promise<string[]> {
    const thinq = connected.filter((one) => one.connection === THINQ);
    const working = thinq.find((one) => one.status === "ok");
    if (!working) return [];
    const now = Date.now();
    if (now - (looked.get(installedAppId) ?? 0) < LOOK_AGAIN_MS) return [];
    looked.set(installedAppId, now);

    const units = await accounts.discoverUnits(LG_SPEAKER, true);
    if (units.length === 0) return [];
    const credentialsOf = async (id: string) =>
        (await accounts.accountWithCredentials(installedAppId, id)).credentials;

    const taken = new Set<string>();
    for (const one of thinq)
        for (const key of accounts.speakersAddedOf(await credentialsOf(one.id))) taken.add(key);
    for (const one of connected) {
        if (one.connection !== LG_SPEAKER) continue;
        const held = await credentialsOf(one.id);
        for (const key of [held.host, held["host@mac"]]) if (key) taken.add(key.toUpperCase());
    }

    const added: string[] = [];
    for (const unit of units) {
        const keys = [unit.mac, unit.address].filter((key): key is string => !!key);
        if (keys.some((key) => taken.has(key.toUpperCase()))) continue;
        // The MAC is stored where known, so a new lease does not lose it.
        const host = unit.mac ?? unit.address;
        try {
            const [device] = await accounts.driverFor(LG_SPEAKER).list({ host });
            const account = await accounts.connectAccount(installedAppId, {
                connection: LG_SPEAKER,
                label: device?.name || unit.name,
                fields: { host }
            });
            added.push(account.id);
            await accounts.rememberSpeakers(installedAppId, working.id, [host.toUpperCase()]);
        } catch (caught) {
            console.warn("places: an LG speaker did not answer while being added", caught);
        }
    }
    return added;
}
