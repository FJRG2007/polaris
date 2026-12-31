/**
 * Everything a Home Assistant install has, as devices.
 *
 * One connection brings the whole house: whatever Home Assistant already talks
 * to - Zigbee, Z-Wave, a hundred cloud integrations - arrives through its own
 * API, so a house that has it needs nothing else here. The same domains are
 * taken as from a broker (`mqtt-discovery`): switches, lights, locks and the two
 * kinds of sensor - air conditioners, from `climate.*`
 * (`home-assistant-climate.ts`), and air purifiers and humidifiers, from `fan.*`
 * and `humidifier.*` with the sensors on the same device
 * (`home-assistant-air.ts`). Covers, media players and plain fans are left out
 * until Polaris has an honest control for them.
 *
 * An entity id is the row's id, because it is what Home Assistant itself keeps
 * stable across renames and restarts.
 *
 * Server-only.
 */

import { HomeError } from "../home-error";
import * as ha from "../integrations/home-assistant-api";
import {
    BINARY_WORDS,
    MEASURE_UNITS,
    airHeadline,
    climateCommandOf,
    lightCommandOf,
    type DeviceKind
} from "../device-kinds";
import { haClimateService, haClimateSettings } from "./home-assistant-climate";
import { haLightData, haLightSettings } from "./home-assistant-light";
import { haAirService, haAirSettings, haAirUnits, type HaAirUnit } from "./home-assistant-air";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type DeviceWrite
} from "./contract";
import { asOne, byGroup, positionsBy, sendSegments } from "./write-batch";

export const HOME_ASSISTANT = "home-assistant";

function homeOf(credentials: Credentials): ha.HomeAssistant {
    const url = credentials.url?.trim();
    const token = credentials.token?.trim();
    if (!url) throw new HomeError("That connection is missing the device's address");
    if (!token) throw new HomeError("That connection is missing its token");
    const home = ha.homeAssistant(url, token);
    if (!home)
        throw new HomeError("Write the address as http://homeassistant.local:8123, with no path");
    return home;
}

function domainOf(entityId: string): string {
    return entityId.split(".")[0] ?? "";
}

function text(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** The kind an entity is drawn as, or null for a domain that is skipped. A
 *  switch whose device class is `outlet` is a socket. */
function kindOf(entity: ha.HomeAssistantState): DeviceKind | null {
    switch (domainOf(entity.entity_id)) {
        case "switch":
            return text(entity.attributes.device_class) === "outlet" ? "outlet" : "switch";
        case "light":
            return "light";
        case "lock":
            return "lock";
        case "climate":
            return "climate";
        case "sensor":
        case "binary_sensor":
            return "sensor";
        default:
            return null;
    }
}

/** Home Assistant's lock states (`LockState`), as the ones Places draws. */
const LOCK_STATES: Readonly<Record<string, DeviceSnapshot["state"]>> = {
    locked: "locked",
    unlocked: "unlocked",
    open: "unlatched",
    jammed: "jammed",
    locking: "moving",
    unlocking: "moving",
    opening: "moving"
};

function stateOf(kind: DeviceKind, raw: string): DeviceSnapshot["state"] {
    if (kind === "sensor") return "unknown";
    if (kind === "lock") return LOCK_STATES[raw] ?? "unknown";
    // A climate entity's state is its HVAC mode, and every one but `off` is on.
    if (kind === "climate") return raw === "off" ? "off" : raw === "unknown" ? "unknown" : "on";
    return raw === "on" ? "on" : raw === "off" ? "off" : "unknown";
}

function readingOf(entity: ha.HomeAssistantState): { value: string; unit: string } | null {
    const raw = entity.state;
    if (raw === "unavailable" || raw === "unknown" || !raw) return null;
    if (domainOf(entity.entity_id) === "binary_sensor") {
        const words = BINARY_WORDS[text(entity.attributes.device_class)];
        const on = raw === "on";
        return { value: words ? (on ? words.on : words.off) : on ? "On" : "Off", unit: "" };
    }
    return { value: raw, unit: text(entity.attributes.unit_of_measurement) };
}

/** An air conditioner's room temperature, as its reading. */
function climateReading(
    entity: ha.HomeAssistantState,
    unit: "C" | "F"
): { value: string; unit: string } | null {
    const current = entity.attributes.current_temperature;
    return typeof current === "number" && Number.isFinite(current)
        ? { value: String(current), unit: `°${unit}` }
        : null;
}

function toSnapshot(entity: ha.HomeAssistantState, unit: "C" | "F" = "C"): DeviceSnapshot | null {
    const kind = kindOf(entity);
    if (!kind) return null;
    // "unavailable" is Home Assistant saying it cannot reach the device.
    const online = entity.state !== "unavailable";
    const reading =
        kind === "sensor"
            ? readingOf(entity)
            : kind === "climate"
              ? climateReading(entity, unit)
              : null;
    return {
        externalId: entity.entity_id,
        kind,
        name: text(entity.attributes.friendly_name) || entity.entity_id,
        model: null,
        firmware: null,
        state: online ? stateOf(kind, entity.state) : "unknown",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online,
        value: reading?.value ?? null,
        unit: reading?.unit ?? null,
        climate: kind === "climate" && online ? haClimateSettings(entity, unit) : null,
        light: kind === "light" && online ? haLightSettings(entity) : null
    };
}

/** The domains a purifier or humidifier is made of. */
const AIR_DOMAINS = ["fan", "humidifier"];

/** The purifiers and humidifiers in a house. Asks Home Assistant which entities
 *  share a device only when there is a fan or a humidifier to ask about. */
async function airUnitsOf(
    home: ha.HomeAssistant,
    states: readonly ha.HomeAssistantState[]
): Promise<HaAirUnit[]> {
    if (!states.some((entity) => AIR_DOMAINS.includes(domainOf(entity.entity_id)))) return [];
    const devices = await ha.homeAssistantDevices(home, AIR_DOMAINS).catch(() => new Map());
    return haAirUnits(states, devices);
}

/** A purifier, as a row: its power, its settings, and its headline figure. */
function airSnapshot(unit: HaAirUnit): DeviceSnapshot {
    const entity = unit.primary;
    const online = entity.state !== "unavailable";
    const air = online ? haAirSettings(unit) : null;
    const headline = air ? airHeadline(air) : null;
    return {
        externalId: entity.entity_id,
        kind: "air",
        name: text(entity.attributes.friendly_name) || entity.entity_id,
        model: null,
        firmware: null,
        state: !online
            ? "unknown"
            : entity.state === "on"
              ? "on"
              : entity.state === "off"
                ? "off"
                : "unknown",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online,
        value: headline?.value ?? null,
        unit: headline ? MEASURE_UNITS[headline.measure] || null : null,
        air
    };
}

/** The service an action is, per domain. */
function serviceFor(domain: string, action: string): string | null {
    if (domain === "switch" || domain === "light") {
        return action === "turn-on" ? "turn_on" : action === "turn-off" ? "turn_off" : null;
    }
    if (domain === "lock") {
        return action === "lock"
            ? "lock"
            : action === "unlock"
              ? "unlock"
              : action === "unlatch"
                ? "open"
                : null;
    }
    return null;
}

interface HaCall {
    readonly domain: string;
    readonly service: string;
    readonly data: Record<string, unknown>;
    readonly entity: string;
    readonly done: (result: PromiseSettledResult<void>) => void;
}

/** One request for calls that say the same thing to different entities. One it
 *  will not take refuses the whole request, so those are then asked one by one
 *  and only that one fails. */
async function haMake(home: ha.HomeAssistant, calls: readonly HaCall[]): Promise<void> {
    const { domain, service, data } = calls[0]!;
    const send = (entity: string | string[]) => ha.callService(home, domain, service, entity, data);
    const [together] = await asOne(1, () =>
        send(calls.length > 1 ? calls.map((each) => each.entity) : calls[0]!.entity)
    );
    const alone =
        calls.length > 1 &&
        together!.status === "rejected" &&
        !(together!.reason instanceof DriverError && together!.reason.kind === "unreachable");
    await Promise.all(
        calls.map(async (call) =>
            call.done(alone ? (await asOne(1, () => send(call.entity)))[0]! : together!)
        )
    );
}

/** Calls asked for in the same turn, made once per thing said. */
function haCalls(home: ha.HomeAssistant) {
    let waiting: HaCall[] = [];
    return (entity: string, service: string, data: Record<string, unknown>) =>
        new Promise<void>((resolve, reject) => {
            if (waiting.length === 0) {
                setTimeout(() => {
                    const taken = waiting;
                    waiting = [];
                    const same = positionsBy(taken, (each) =>
                        JSON.stringify([each.domain, each.service, each.data])
                    );
                    for (const group of same)
                        void haMake(
                            home,
                            group.map((index) => taken[index]!)
                        );
                }, 0);
            }
            const done = (result: PromiseSettledResult<void>) =>
                result.status === "fulfilled" ? resolve() : reject(result.reason);
            waiting.push({ domain: domainOf(entity), service, data, entity, done });
        });
}

/** Lights and switches: each one's writes folded into its calls, and calls that
 *  say the same thing made once for all of them. Everything else one at a time. */
function haSend(
    home: ha.HomeAssistant,
    writes: readonly DeviceWrite[],
    single: (write: DeviceWrite) => Promise<void>
): Promise<PromiseSettledResult<void>[]> {
    const call = haCalls(home);
    return byGroup(
        writes,
        positionsBy(writes, (write) => write.device.externalId),
        async (members) => {
            const entity = members[0]!.device.externalId;
            const domain = domainOf(entity);
            if (domain !== "light" && domain !== "switch") {
                const results: PromiseSettledResult<void>[] = [];
                for (const write of members)
                    results.push((await asOne(1, () => single(write)))[0]!);
                return results;
            }
            return sendSegments(members, async (segment) => {
                if (segment.off) return call(entity, "turn_off", {});
                let data: Record<string, unknown> = {};
                for (const write of segment.writes) {
                    const light = domain === "light" ? lightCommandOf(write.command) : undefined;
                    if (!light) {
                        if (!serviceFor(domain, write.action))
                            throw new HomeError("That device cannot be told to do that");
                        continue;
                    }
                    const next = haLightData(light);
                    const { hs_color, color_temp_kelvin, ...rest } = data;
                    data = {
                        ...rest,
                        ...(hs_color && !next.color_temp_kelvin ? { hs_color } : {}),
                        ...(color_temp_kelvin && !next.hs_color ? { color_temp_kelvin } : {}),
                        ...next
                    };
                }
                return call(entity, "turn_on", data);
            });
        }
    );
}

export const homeAssistantDriver: DeviceDriver = {
    connection: HOME_ASSISTANT,

    /** Whether the token opens the API, and whether there is anything in the
     *  house Polaris can draw. */
    async verify(credentials) {
        const home = homeOf(credentials);
        await ha.checkHomeAssistant(home);
        const states = await ha.homeAssistantStates(home);
        if (
            !states.some(
                (entity) =>
                    kindOf(entity) !== null || AIR_DOMAINS.includes(domainOf(entity.entity_id))
            )
        ) {
            throw new DriverError(
                "Home Assistant has no switches, lights, locks or sensors for Polaris to show.",
                "refused"
            );
        }
    },

    async list(credentials) {
        const home = homeOf(credentials);
        const states = await ha.homeAssistantStates(home);
        // Only asked when there is an air conditioner to read in it.
        const unit = states.some((entity) => domainOf(entity.entity_id) === "climate")
            ? await ha.homeAssistantTemperatureUnit(home)
            : "C";
        const air = (await airUnitsOf(home, states)).map(airSnapshot);
        return [
            ...states.flatMap((entity) => {
                const snapshot = toSnapshot(entity, unit);
                return snapshot ? [snapshot] : [];
            }),
            ...air
        ];
    },

    /** Every entity change, as Home Assistant pushes it over its WebSocket. An
     *  air unit's sensors are entities of their own and are caught by the
     *  next turn instead. */
    async listen(credentials, changed, signal, live) {
        await ha.listenHomeAssistant(
            homeOf(credentials),
            (entityId) => changed([entityId]),
            signal,
            () => live(true)
        );
    },

    batching: {
        hub: true,
        send: (credentials, writes) =>
            haSend(homeOf(credentials), writes, (write) =>
                homeAssistantDriver.act(credentials, write.device, write.action, write.command)
            )
    },

    async act(credentials, device, action, command) {
        const domain = domainOf(device.externalId);
        if (domain === "climate") {
            // Read now: what a mode or a fan speed is called is the entity's own,
            // and the way back to its word is from what it offers today.
            const home = homeOf(credentials);
            const entity = await ha.homeAssistantState(home, device.externalId);
            if (!entity) throw new HomeError("That device is not here");
            const { service, data } = haClimateService(entity, action, climateCommandOf(command));
            await ha.callService(home, domain, service, device.externalId, data);
            return;
        }
        if (AIR_DOMAINS.includes(domain)) {
            // Read now, with the entities beside it: a child lock is a switch
            // of its own, and the humidity is the humidifier's.
            const home = homeOf(credentials);
            const units = await airUnitsOf(home, await ha.homeAssistantStates(home));
            const unit = units.find((entry) => entry.primary.entity_id === device.externalId);
            if (!unit) throw new HomeError("That device is not here");
            const call = haAirService(unit, action, command);
            await ha.callService(home, call.domain, call.service, call.entityId, call.data);
            return;
        }
        const light = domain === "light" ? lightCommandOf(command) : undefined;
        if (light) {
            // Brightness, warmth and color are all `light.turn_on` with what to set.
            await ha.callService(
                homeOf(credentials),
                domain,
                "turn_on",
                device.externalId,
                haLightData(light)
            );
            return;
        }
        const service = serviceFor(domain, action);
        if (!service) throw new HomeError("That device cannot be told to do that");
        await ha.callService(homeOf(credentials), domain, service, device.externalId);
    }
};
