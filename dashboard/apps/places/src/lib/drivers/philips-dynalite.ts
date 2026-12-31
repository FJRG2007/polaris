/**
 * Philips Dynalite lighting areas, through a Dynet Ethernet gateway, as lights.
 *
 * Modeled on Home Assistant's dynalite integration
 * (home-assistant.io/integrations/dynalite, built on python-dynalite-devices):
 * one connection is one gateway, reached over TCP on port 12345 unless it was
 * changed. A Dynet network does not announce its areas, so the ones to bring in
 * are typed - Home Assistant's `area` list.
 *
 * Each area is a light. On is preset 1 and off preset 4, the defaults of that
 * integration's "room" template (`DEFAULT_TEMPLATES`, `room_on: 1`,
 * `room_off: 4`), which is how a Dynalite area is usually programmed. Its state
 * is the preset it reports: 4 is off, any other is on, and an area that does
 * not answer is drawn as not known rather than as off.
 *
 * Server-only.
 */

import { HomeError } from "../home-error";
import { deviceHost } from "../integrations/lan-http";
import { dynetExchange, holdDynet, type DynetHold } from "../integrations/dynet-link";
import { presetOf, requestPreset, selectPreset } from "../integrations/dynet";
import { DEFAULT_DYNALITE_PORT, dynaliteAreas, portOf } from "../device-connections";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type DeviceWrite
} from "./contract";
import { asOne } from "./write-batch";

export const PHILIPS_DYNALITE = "philips-dynalite";

/** The presets an area is switched with. */
export const AREA_ON = 1;
export const AREA_OFF = 4;

/** How long a sync listens for areas to report their presets. */
const LISTEN_MS = 1_500;
/** How long a command waits after writing, so a refusal can arrive. */
const COMMAND_MS = 200;

interface Gateway {
    readonly host: string;
    readonly port: number;
    readonly areas: number[];
}

function gatewayOf(credentials: Credentials): Gateway {
    const typed = credentials.host?.trim();
    if (!typed) throw new HomeError("That connection is missing the device's address");
    const host = deviceHost(typed);
    if (!host) throw new HomeError("Write the address as 192.168.1.30, with no path");
    const port = credentials.port?.trim() ? portOf(credentials.port) : DEFAULT_DYNALITE_PORT;
    if (port === null) throw new HomeError("Type a port number from 1 to 65535");
    const areas = dynaliteAreas(credentials.areas ?? "");
    if (!areas) throw new HomeError("List the area numbers to bring in");
    return { host, port, areas };
}

/** How long a held link's presets stand before the areas are asked again: a
 *  little under the account's reconciliation. */
const ASK_AGAIN_MS = 4 * 60 * 1000;

/** A listened-to gateway: its one link, and what was heard on it. */
interface Held {
    readonly link: DynetHold;
    readonly presets: Map<number, number>;
    askedAt: number;
}

const held = new Map<string, Held>();

function keyOf(gateway: Gateway): string {
    return `${gateway.host}:${gateway.port}`;
}

/** Ask every area over the held link and give the answers time to arrive. */
async function askHeld(entry: Held, areas: readonly number[]): Promise<void> {
    entry.askedAt = Date.now();
    await entry.link.send(areas.map((area) => requestPreset(area)));
    await new Promise((resolve) => setTimeout(resolve, LISTEN_MS));
}

/** The preset each area last said it is in, from what was heard. */
async function presets(gateway: Gateway): Promise<Map<number, number>> {
    const entry = held.get(keyOf(gateway));
    if (entry) {
        if (Date.now() - entry.askedAt >= ASK_AGAIN_MS) await askHeld(entry, gateway.areas);
        return new Map(entry.presets);
    }
    const heard = await dynetExchange(
        gateway.host,
        gateway.port,
        gateway.areas.map((area) => requestPreset(area)),
        LISTEN_MS
    );
    const found = new Map<number, number>();
    for (const message of heard) {
        if (!gateway.areas.includes(message.area)) continue;
        const preset = presetOf(message);
        if (preset !== null) found.set(message.area, preset);
    }
    return found;
}

function areaId(area: number): string {
    return `area-${area}`;
}

function areaOf(externalId: string): number {
    const found = /^area-(\d{1,3})$/.exec(externalId);
    const area = found ? Number(found[1]) : NaN;
    if (!Number.isInteger(area) || area < 1 || area > 255) {
        throw new DriverError("That device is not a Dynalite area.", "refused");
    }
    return area;
}

export const philipsDynaliteDriver: DeviceDriver = {
    connection: PHILIPS_DYNALITE,
    /** Hear the network over one held link: a panel's preset is broadcast on
     *  it (python-dynalite-devices). Reads and commands go over the same one. */
    async listen(credentials, changed, signal, live) {
        const gateway = gatewayOf(credentials);
        const key = keyOf(gateway);
        const presets = new Map<number, number>();
        let lost = () => {};
        const closed = new Promise<void>((resolve) => (lost = resolve));
        const link = await holdDynet(
            gateway.host,
            gateway.port,
            (message) => {
                const preset = presetOf(message);
                if (preset === null || !gateway.areas.includes(message.area)) return;
                if (presets.get(message.area) === preset) return;
                presets.set(message.area, preset);
                changed([areaId(message.area)]);
            },
            () => lost()
        );
        const entry: Held = { link, presets, askedAt: 0 };
        const abort = () => link.close();
        signal.addEventListener("abort", abort, { once: true });
        try {
            if (signal.aborted) return;
            held.set(key, entry);
            await askHeld(entry, gateway.areas);
            live(true);
            changed([]);
            await closed;
        } finally {
            if (held.get(key) === entry) held.delete(key);
            signal.removeEventListener("abort", abort);
            link.close();
        }
    },

    /** The gateway answers on its port. Areas are not required to answer: an
     *  area with nothing programmed on it is silent, and still switchable. */
    async verify(credentials) {
        const gateway = gatewayOf(credentials);
        await presets(gateway);
    },

    async list(credentials) {
        const gateway = gatewayOf(credentials);
        const known = await presets(gateway);
        return gateway.areas.map((area): DeviceSnapshot => {
            const preset = known.get(area);
            return {
                externalId: areaId(area),
                kind: "light",
                name: `Area ${area}`,
                model: "Dynalite area",
                firmware: null,
                state: preset === undefined ? "unknown" : preset === AREA_OFF ? "off" : "on",
                doorState: "none",
                batteryPercent: null,
                batteryCritical: false,
                online: true
            };
        });
    },

    batching: {
        hub: true,
        send: (credentials, writes) => selectAreas(credentials, writes)
    },

    async act(credentials, device, action) {
        const [result] = await selectAreas(credentials, [{ device, action }]);
        if (result!.status === "rejected") throw result!.reason;
    }
};

/** Every area's preset in one exchange with the gateway, the last word per area
 *  winning; a write an area cannot take fails alone. */
async function selectAreas(
    credentials: Credentials,
    writes: readonly DeviceWrite[]
): Promise<PromiseSettledResult<void>[]> {
    const gateway = gatewayOf(credentials);
    const presets = new Map<number, number>();
    const results = writes.map((write): PromiseSettledResult<void> => {
        const { action } = write;
        try {
            if (action !== "turn-on" && action !== "turn-off") {
                throw new HomeError("A Dynalite area cannot be told to do that");
            }
            const area = areaOf(write.device.externalId);
            if (!gateway.areas.includes(area)) {
                throw new DriverError("That area is no longer on this connection.", "refused");
            }
            presets.delete(area);
            presets.set(area, action === "turn-on" ? AREA_ON : AREA_OFF);
            return { status: "fulfilled", value: undefined };
        } catch (reason) {
            return { status: "rejected", reason };
        }
    });
    if (presets.size === 0) return results;
    const messages = [...presets].map(([area, preset]) => selectPreset(area, preset));
    const entry = held.get(keyOf(gateway));
    const [sent] = await asOne(1, async () => {
        if (!entry) return void (await dynetExchange(gateway.host, gateway.port, messages, COMMAND_MS));
        await entry.link.send(messages);
        // The gateway does not echo to the sender: what was sent is the state.
        for (const [area, preset] of presets) entry.presets.set(area, preset);
    });
    return results.map((result) => (result.status === "fulfilled" ? sent! : result));
}
