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
 * Read on the cloud cadence. The list of devices and each profile change
 * rarely and are held; a state is read fresh at each turn, and pressing
 * refresh or a control throws what is held away.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { HomeError } from "../home-error";
import * as profiles from "../profile-kinds";
import * as thinq from "../integrations/thinq-api";
import { readThinqProfile, thinqControlBody } from "../integrations/thinq-profile";
import { DriverError, type Credentials, type DeviceDriver, type DeviceSnapshot } from "./contract";

export const LG_THINQ = "lg-thinq";

const DEVICES_TTL_MS = 10 * 60_000;
const PROFILE_TTL_MS = 6 * 60 * 60_000;
/** Below the slowest cadence an account is read at, so every turn reads anew,
 *  and above the gap between a press and its first follow-up. */
const STATE_TTL_MS = 20_000;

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

/** A device's state, or null when it is not connected to ThinQ: one appliance
 *  unplugged is that appliance's problem, not the account's. */
async function stateOf(keys: thinq.ThinqCredentials, deviceId: string): Promise<unknown | null> {
    const cache = heldFor(keys);
    const kept = cache.states.get(deviceId);
    if (kept && Date.now() - kept.at < STATE_TTL_MS) return kept.state;
    try {
        const state = await thinq.thinqState(keys, deviceId);
        cache.states.set(deviceId, { at: Date.now(), state });
        return state;
    } catch (caught) {
        if (
            caught instanceof DriverError &&
            (caught.message === thinq.THINQ_DEVICE_OFFLINE ||
                caught.message === thinq.THINQ_DEVICE_GONE)
        ) {
            return null;
        }
        throw caught;
    }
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
        const rows: DeviceSnapshot[] = [];
        for (const device of devices) {
            const profile = await profileOf(keys, device.deviceId);
            const state = await stateOf(keys, device.deviceId);
            rows.push(thinqSnapshot(device, profile, state));
        }
        return rows;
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
        if (!property || value === null || !property.writable || !profiles.acceptsValue(property, value))
            throw new HomeError("An LG appliance cannot be told to do that");
        await thinq.thinqControl(keys, device.externalId, thinqControlBody(property, value));
        heldFor(keys).states.delete(device.externalId);
    }
};
