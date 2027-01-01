/**
 * LG appliances over LG's ThinQ Connect API, as devices.
 *
 * One connection is the LG account, reached with a Personal Access Token and
 * the country the account was made in. Every device the account lists
 * arrives, and each is drawn from the capability profile LG publishes for it
 * (`integrations/thinq-profile`, `profile-kinds`) rather than from a list of
 * models kept here: a machine where the profile has a power switch, equipment
 * where it has none.
 *
 * What ThinQ Connect lists is LG's choice. Their published device types are
 * home appliances - air conditioners, washers, fridges, ovens, purifiers and
 * the like - and no audio product: speakers, soundbars and the Sound Suite are
 * not reachable through it, so they never appear here. A type LG adds later
 * arrives on its own, drawn from its profile like the rest.
 *
 * An appliance says when it changes (`thinq-mqtt`), and its state is read
 * again then; the rest of the account is only read to reconcile. Without that
 * channel it is read on the cloud cadence. The list of devices and each profile
 * change rarely and are held, and pressing refresh or a control throws what is
 * held away.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { HomeError } from "../home-error";
import * as profiles from "../profile-kinds";
import * as thinq from "../integrations/thinq-api";
import { listenThinq } from "../integrations/thinq-mqtt";
import { readThinqProfile, thinqControlBody } from "../integrations/thinq-profile";
import { DriverError, type Credentials, type DeviceDriver, type DeviceSnapshot } from "./contract";

export const LG_THINQ = "lg-thinq";

const DEVICES_TTL_MS = 10 * 60_000;
const PROFILE_TTL_MS = 6 * 60 * 60_000;
/** Below the slowest cadence an account is read at, so every turn reads anew,
 *  and above the gap between a press and its first follow-up. */
const STATE_TTL_MS = 20_000;
/** How long a state read before still stands in for one LG was too busy, slow
 *  or limited to answer this turn. */
const STALE_STATE_MS = 10 * 60_000;
/** How long a state stands while the appliance would have said it changed: a
 *  little under the account's reconciliation. */
const LISTENED_STATE_MS = 4 * 60_000;
/** Appliances read at once in one turn. */
const READ_CONCURRENCY = 4;

function credentialsOf(credentials: Credentials): thinq.ThinqCredentials {
    const token = credentials.token?.trim();
    const country = credentials.country?.trim().toUpperCase();
    if (!token || !country) throw new HomeError("That connection is missing its keys");
    return { token, country };
}

interface Held {
    devices?: { at: number; list: thinq.ThinqDevice[] };
    profiles: Map<string, { at: number; profile: unknown }>;
    states: Map<string, { at: number; state: unknown }>;
    /** Every appliance's events are arriving. */
    listening?: boolean;
}

/** Held answers per account. The key is a hash so no token sits in a map key. */
const held = new Map<string, Held>();

function keyOf(keys: thinq.ThinqCredentials): string {
    return createHash("sha256").update(`${keys.country}:${keys.token}`).digest("hex");
}

function heldFor(keys: thinq.ThinqCredentials): Held {
    const id = keyOf(keys);
    let entry = held.get(id);
    if (!entry) {
        entry = { profiles: new Map(), states: new Map() };
        held.set(id, entry);
    }
    return entry;
}

/** Forget everything held, for a test or a refresh. */
export function forgetThinq(keys?: thinq.ThinqCredentials): void {
    if (!keys) held.clear();
    else held.delete(keyOf(keys));
}

async function devicesOf(keys: thinq.ThinqCredentials) {
    const cache = heldFor(keys);
    if (cache.devices && Date.now() - cache.devices.at < DEVICES_TTL_MS) return cache.devices.list;
    const list = await thinq.thinqDevices(keys);
    cache.devices = { at: Date.now(), list };
    return list;
}

async function profileOf(keys: thinq.ThinqCredentials, deviceId: string): Promise<unknown> {
    const cache = heldFor(keys);
    const kept = cache.profiles.get(deviceId);
    if (kept && Date.now() - kept.at < PROFILE_TTL_MS) return kept.profile;
    const profile = await thinq.thinqProfile(keys, deviceId);
    cache.profiles.set(deviceId, { at: Date.now(), profile });
    return profile;
}

interface StateRead {
    readonly state: unknown | null;
    /** Why LG could not answer for this appliance this turn, when it could not. */
    readonly missed: DriverError | null;
}

/** A device's state, or null when it is not connected to ThinQ: one appliance
 *  unplugged, busy or slow is that appliance's problem, not the account's. A
 *  read LG could not answer this turn keeps the last state held for it. */
async function stateOf(keys: thinq.ThinqCredentials, deviceId: string): Promise<StateRead> {
    const cache = heldFor(keys);
    const kept = cache.states.get(deviceId);
    const stands = cache.listening ? LISTENED_STATE_MS : STATE_TTL_MS;
    if (kept && Date.now() - kept.at < stands) return { state: kept.state, missed: null };
    try {
        const state = await thinq.thinqState(keys, deviceId);
        cache.states.set(deviceId, { at: Date.now(), state });
        return { state, missed: null };
    } catch (caught) {
        if (
            caught instanceof DriverError &&
            (caught.message === thinq.THINQ_DEVICE_OFFLINE ||
                caught.message === thinq.THINQ_DEVICE_GONE)
        ) {
            return { state: null, missed: null };
        }
        if (caught instanceof DriverError && caught.kind === "unreachable") {
            const stale = kept && Date.now() - kept.at < STALE_STATE_MS ? kept.state : null;
            return { state: stale, missed: caught };
        }
        throw caught;
    }
}

/** Each item through `read`, a few at a time, in the order given. */
async function eachLimited<T, R>(
    items: readonly T[],
    limit: number,
    read: (item: T) => Promise<R>
): Promise<R[]> {
    const out = new Array<R>(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next++;
            out[index] = await read(items[index]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

/** One device as Places draws it. */
export function thinqSnapshot(
    device: thinq.ThinqDevice,
    profile: unknown,
    state: unknown | null
): DeviceSnapshot {
    const online = state !== null;
    const type = device.deviceInfo.deviceType;
    const view = readThinqProfile(type, profile, state);
    return {
        externalId: device.deviceId,
        kind: view.power ? "machine" : "equipment",
        name: device.deviceInfo.alias?.trim() || profiles.spellOut(type) || device.deviceId,
        model: device.deviceInfo.modelName?.trim() || null,
        firmware: null,
        state: profiles.profileState(view, online),
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online,
        profile: view
    };
}

export const lgThinqDriver: DeviceDriver = {
    connection: LG_THINQ,
    /** Hear the appliances' events (`thinq-mqtt`). */
    async listen(credentials, changed, signal, live) {
        const keys = credentialsOf(credentials);
        try {
            await listenThinq(
                keys,
                (deviceId) => {
                    // Read again now; still there to stand in if LG cannot say.
                    const kept = heldFor(keys).states.get(deviceId);
                    if (kept) kept.at = Math.min(kept.at, Date.now() - LISTENED_STATE_MS);
                    changed([deviceId]);
                },
                signal,
                (every) => {
                    // What moved while nothing was heard is read now.
                    heldFor(keys).states.clear();
                    heldFor(keys).listening = every;
                    if (every) live(true);
                    changed([]);
                }
            );
        } finally {
            heldFor(keys).listening = false;
        }
    },

    /** ThinQ Connect names no account, so the token is what tells two
     *  connections apart: the same one twice is one LG account twice. Hashed,
     *  since this is stored beside the sealed secret, not inside it. */
    identity(credentials) {
        const token = credentials.token?.trim();
        const country = credentials.country?.trim().toUpperCase();
        return token && country ? `token:${keyOf({ token, country })}` : null;
    },

    /** Whether the token works for that country. Read fresh, never held. */
    async verify(credentials) {
        const keys = credentialsOf(credentials);
        forgetThinq(keys);
        await thinq.thinqDevices(keys);
        return { ...credentials, token: keys.token, country: keys.country };
    },

    async list(credentials) {
        const keys = credentialsOf(credentials);
        const devices = await devicesOf(keys);
        const reads = await eachLimited(devices, READ_CONCURRENCY, async (device) => {
            const profile = await profileOf(keys, device.deviceId);
            return { device, profile, ...(await stateOf(keys, device.deviceId)) };
        });
        // Every appliance missed at once is LG or the way to it, not one appliance.
        const missed = reads.find((read) => read.missed)?.missed;
        if (missed && reads.every((read) => read.missed)) throw missed;
        return reads.map(({ device, profile, state }) => thinqSnapshot(device, profile, state));
    },

    /** Somebody pressed refresh: read everything fresh. */
    async probe(credentials) {
        forgetThinq(credentialsOf(credentials));
    },

    async act(credentials, device, action, command) {
        const keys = credentialsOf(credentials);
        const view = readThinqProfile("", await profileOf(keys, device.externalId), null);
        let property: profiles.ProfileProperty | null = null;
        let value: profiles.ProfileValue | null = null;
        if (action === "turn-on" || action === "turn-off") {
            property = profiles.profileProperty(view, view.power ?? "");
            value = action === "turn-on" ? profiles.POWER_ON : profiles.POWER_OFF;
        } else if (action === "set-option") {
            const parsed = profiles.profileCommandSchema.safeParse(command);
            if (parsed.success) {
                property = profiles.profileProperty(view, parsed.data.property);
                value = parsed.data.value;
            }
        }
        if (
            !property ||
            value === null ||
            !property.writable ||
            !profiles.acceptsValue(property, value)
        )
            throw new HomeError("An LG appliance cannot be told to do that");
        await thinq.thinqControl(keys, device.externalId, thinqControlBody(property, value));
        heldFor(keys).states.delete(device.externalId);
    }
};
