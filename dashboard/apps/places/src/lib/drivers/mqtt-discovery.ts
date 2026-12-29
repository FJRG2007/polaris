/**
 * Anything that announces itself on an MQTT broker.
 *
 * There is a convention every serious smart-home bridge already publishes:
 * alongside its state, a device writes a retained description of itself under a
 * discovery prefix, saying what it is, where its state is and where to send it a
 * command. Zigbee2MQTT does it, Tasmota does it, ESPHome does it, Shelly does it,
 * and so does anything written against them - which is why this one driver is
 * worth more than a shelf of per-make ones: a house with a Zigbee bridge gets
 * every bulb, plug and relay on it from a single connection.
 *
 * It is deliberately not a "Home Assistant" connection. The convention is what is
 * being read, not a product: nothing here talks to Home Assistant, nothing needs
 * it installed, and a broker that has one on it is simply a broker with these
 * topics on it.
 *
 * Only what Polaris can honestly draw is taken: things that are on or off
 * (sirens included), things that lock, things that read, and the buttons and
 * choices a device offers, gathered on one settings row per physical device. A
 * thermostat and a blind announce themselves the same way and are skipped rather
 * than listed with controls that would mean something else.
 *
 * A bridge does not retain what a device last said unless it is told to
 * (Zigbee2MQTT's default), so a reading heard by the live subscription is kept
 * here until the broker holds a newer one, and a device nothing has been heard
 * from yet is marked `unheard` so what was last stored stands.
 *
 * Server-only.
 */

import { z } from "zod";
import { HomeError } from "../home-error";
import * as broker from "../integrations/mqtt-broker";
import { BINARY_WORDS, profileView, type DeviceKind } from "../device-kinds";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type DeviceWrite
} from "./contract";
import { asOne, byGroup, positionsBy } from "./write-batch";

export const MQTT_DISCOVERY = "mqtt-discovery";

/** The convention's own default prefix, and what every bridge uses unless
 *  somebody changed it. */
export const DEFAULT_DISCOVERY_PREFIX = "homeassistant";

export const DEFAULT_BROKER_PORT = 1883;

/**
 * The components worth taking, as kinds.
 *
 * A switch is a switch and a light is a light. The two sensor components are
 * everything else a house is full of - a temperature, a door contact, a movement
 * detector - and they arrive as one kind here because what Polaris does with all
 * of them is the same: read them and draw what they said.
 */
const COMPONENT_KINDS: Readonly<Record<string, DeviceKind>> = {
    switch: "switch",
    light: "light",
    lock: "lock",
    siren: "switch",
    sensor: "sensor",
    binary_sensor: "sensor",
    // Offered rather than held: the choices of one device share a settings row.
    button: "equipment",
    select: "equipment"
};

/** A battery this low or lower is one to change, where the device does not say
 *  so itself. */
const LOW_BATTERY_PERCENT = 15;

/** How many readings heard live are kept, across every broker. */
const HEARD_LIMIT = 20_000;

/** How often a listener may ask the bridges to say everything again. */
const ANNOUNCE_EVERY_MS = 10 * 60_000;

/**
 * What a device says about itself.
 *
 * The convention allows abbreviated keys - `stat_t` for `state_topic`, `cmd_t`
 * for `command_topic` - and Tasmota uses them by default to keep its payloads
 * small, so both spellings are read. Everything is optional: this is somebody
 * else's JSON, and a description missing the half that matters is skipped rather
 * than drawn as a device that cannot be reached.
 */
const configSchema = z
    .object({
        name: z.string().optional(),
        unique_id: z.string().optional(),
        uniq_id: z.string().optional(),
        object_id: z.string().optional(),
        state_topic: z.string().optional(),
        stat_t: z.string().optional(),
        command_topic: z.string().optional(),
        cmd_t: z.string().optional(),
        value_template: z.string().optional(),
        val_tpl: z.string().optional(),
        payload_on: z.union([z.string(), z.number(), z.boolean()]).optional(),
        pl_on: z.union([z.string(), z.number(), z.boolean()]).optional(),
        payload_off: z.union([z.string(), z.number(), z.boolean()]).optional(),
        pl_off: z.union([z.string(), z.number(), z.boolean()]).optional(),
        state_on: z.union([z.string(), z.number(), z.boolean()]).optional(),
        state_off: z.union([z.string(), z.number(), z.boolean()]).optional(),
        payload_lock: z.string().optional(),
        payload_unlock: z.string().optional(),
        state_locked: z.string().optional(),
        state_unlocked: z.string().optional(),
        unit_of_measurement: z.string().optional(),
        unit_of_meas: z.string().optional(),
        device_class: z.string().optional(),
        dev_cla: z.string().optional(),
        availability_topic: z.string().optional(),
        avty_t: z.string().optional(),
        availability: z
            .array(
                z.object({
                    topic: z.string(),
                    payload_available: z.string().optional(),
                    payload_not_available: z.string().optional()
                })
            )
            .optional(),
        availability_mode: z.string().optional(),
        entity_category: z.string().optional(),
        enabled_by_default: z.boolean().optional(),
        payload_press: z.union([z.string(), z.number(), z.boolean()]).optional(),
        options: z.array(z.string().max(200)).max(100).optional(),
        payload_available: z.string().optional(),
        payload_not_available: z.string().optional(),
        device: z
            .object({
                name: z.string().optional(),
                model: z.string().optional(),
                manufacturer: z.string().optional(),
                sw_version: z.string().optional(),
                identifiers: z.union([z.string(), z.array(z.string())]).optional()
            })
            .optional()
    })
    .passthrough();

type Config = z.infer<typeof configSchema>;

/** One entry that was found, kept whole so `act` can use the same description the
 *  list was built from. */
interface Announced {
    readonly id: string;
    readonly kind: DeviceKind;
    /** The convention's own word for it. Two of them are one kind here and are
     *  not read the same way, which is the only reason this is kept. */
    readonly component: string;
    readonly config: Config;
    /** The physical device it belongs to, as the bridge identifies it. */
    readonly unit: string | null;
}

/** What was last heard on a topic nobody retains, by broker and topic. */
const heard = new Map<string, string>();
const announced = new Map<string, number>();

function heardKey(address: broker.BrokerAddress, topic: string): string {
    return JSON.stringify([
        address.host,
        address.port,
        address.username,
        address.password,
        topic
    ]);
}

/** Forget everything heard, for tests. */
export function forgetHeard(): void {
    heard.clear();
    announced.clear();
}

function remember(key: string, raw: string): void {
    heard.delete(key);
    heard.set(key, raw);
    if (heard.size > HEARD_LIMIT) heard.delete(heard.keys().next().value!);
}

function brokerOf(credentials: Credentials): broker.BrokerAddress & { prefix: string } {
    const host = credentials.host?.trim();
    if (!host) throw new HomeError("That connection is missing the broker's address");
    const port = Number(credentials.port || DEFAULT_BROKER_PORT);
    return {
        host,
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_BROKER_PORT,
        username: credentials.username ?? "",
        password: credentials.password ?? "",
        prefix: credentials.prefix?.trim() || DEFAULT_DISCOVERY_PREFIX
    };
}

async function speaking<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (caught) {
        if (caught instanceof broker.BrokerError)
            throw new DriverError(caught.message, caught.kind);
        throw caught;
    }
}

/** Either spelling of a key, long first. */
function pick(config: Config, long: keyof Config, short: keyof Config): string | null {
    const value = config[long] ?? config[short];
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A payload as the string it is published as. The convention allows numbers and
 *  booleans in the description where the wire only ever carries text. */
function payload(value: unknown, fallback: string): string {
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return fallback;
}

/**
 * What one description is addressed as, for the life of the row.
 *
 * Their `unique_id` where there is one, because that is what it is for: a bridge
 * restarting, being renamed or moving to another topic keeps it, and a row keyed
 * on the topic instead would become a second device every time. The topic is the
 * fallback for a description that carries no id at all.
 */
function idOf(config: Config, topic: string): string {
    return pick(config, "unique_id", "uniq_id") ?? topic;
}

/** The words a sensor with no name of its own is told apart by. */
function classWords(config: Config): string | null {
    const word = pick(config, "device_class", "dev_cla");
    if (!word) return null;
    const spaced = word.replace(/_/g, " ");
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** What to call it: the device's name where the bridge gave one, then the
 *  entity's, then whatever the topic says. A room full of "Switch" is a room
 *  nobody can use. */
function nameOf(config: Config, topic: string): string {
    const device = config.device?.name?.trim();
    // Several readings of one device with no name of their own would all be
    // called after the device.
    const own = config.name?.trim() || (device ? classWords(config) : null);
    if (device && own && !own.toLowerCase().startsWith(device.toLowerCase()))
        return `${device} ${own}`;
    return device || own || topic.split("/").at(-2) || "Device";
}

/** The key a template names: `value_json.key` or `value_json["key"]`, which is
 *  the whole idiom a template is ever read for here. */
function templateKey(config: Config): string | null {
    const template = pick(config, "value_template", "val_tpl") ?? "";
    const found = /value_json(?:\.([A-Za-z0-9_]+)|\[\s*["']([^"'\]]+)["']\s*\])/.exec(template);
    return found?.[1] ?? found?.[2] ?? null;
}

/**
 * The state of one thing, from whatever its state topic is holding.
 *
 * Two shapes, because both are everywhere: a bare payload ("ON"), and a JSON
 * object with the value under a key ({"state":"ON"}). The convention says which
 * key through a template, and a template is a small language Polaris has no
 * business running - so the common shapes are read directly and anything else
 * reads as unknown rather than as a guess.
 */
function stateOf(
    config: Config,
    raw: string | undefined,
    kind: DeviceKind
): DeviceSnapshot["state"] {
    if (raw === undefined) return "unknown";
    const text = raw.trim();
    let value = text;
    if (text.startsWith("{")) {
        try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            const held = parsed[templateKey(config) ?? "state"] ?? parsed.state ?? parsed.value;
            if (held === undefined) return "unknown";
            value = typeof held === "string" ? held : String(held);
        } catch {
            return "unknown";
        }
    }

    if (kind === "lock") {
        const locked = config.state_locked ?? "LOCKED";
        const unlocked = config.state_unlocked ?? "UNLOCKED";
        if (value === locked) return "locked";
        if (value === unlocked) return "unlocked";
        if (value === "JAMMED") return "jammed";
        return "unknown";
    }

    const on = payload(config.state_on ?? config.payload_on ?? config.pl_on, "ON");
    const off = payload(config.state_off ?? config.payload_off ?? config.pl_off, "OFF");
    if (value === on) return "on";
    if (value === off) return "off";
    return "unknown";
}

/**
 * What a sensor last read, as the line to draw.
 *
 * The same two shapes as a state - a bare payload, or JSON with the value under
 * the key a template names - because a bridge publishes both for the same device.
 * A binary one is turned into words by its device class: "on" is what a contact
 * publishes and "Open" is what somebody needs to read.
 */
function readingOf(
    config: Config,
    component: string,
    raw: string | undefined
): { value: string; unit: string } | null {
    if (raw === undefined) return null;
    const text = raw.trim();
    let value = text;
    if (text.startsWith("{")) {
        try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            const named = templateKey(config);
            const held = named ? parsed[named] : (parsed.value ?? parsed.state);
            if (held === undefined || held === null) return null;
            value = typeof held === "string" ? held : String(held);
        } catch {
            return null;
        }
    }
    if (!value) return null;

    if (component === "binary_sensor") {
        const on = payload(config.payload_on ?? config.pl_on, "ON");
        const words = BINARY_WORDS[pick(config, "device_class", "dev_cla") ?? ""];
        if (!words) return { value: value === on ? "On" : "Off", unit: "" };
        return { value: value === on ? words.on : words.off, unit: "" };
    }
    return { value, unit: pick(config, "unit_of_measurement", "unit_of_meas") ?? "" };
}

/** The topics that say whether a device is reachable, in either of the
 *  convention's two spellings. */
function availabilityOf(config: Config): { topic: string; here: string; away: string }[] {
    const single = pick(config, "availability_topic", "avty_t");
    const listed: NonNullable<Config["availability"]> =
        config.availability ?? (single ? [{ topic: single }] : []);
    return listed.map((entry) => ({
        topic: entry.topic,
        here: entry.payload_available ?? config.payload_available ?? "online",
        away: entry.payload_not_available ?? config.payload_not_available ?? "offline"
    }));
}

/** Whether the bridge says this one is reachable. No availability topic means
 *  nothing was claimed, which is not the same as being offline. */
function onlineOf(config: Config, held: Map<string, string>): boolean {
    const answers = availabilityOf(config).flatMap(({ topic, here, away }) => {
        const raw = held.get(topic)?.trim();
        if (raw === undefined) return [];
        // Zigbee2MQTT publishes {"state":"online"} on these topics.
        let said = raw;
        if (raw.startsWith("{")) {
            try {
                said = String((JSON.parse(raw) as { state?: unknown }).state ?? "");
            } catch {
                return [];
            }
        }
        if (said === away) return [false];
        if (said === here) return [true];
        return [!said.includes(away)];
    });
    if (answers.length === 0) return true;
    return config.availability_mode === "any" ? answers.some(Boolean) : answers.every(Boolean);
}

/** Everything announcing itself under the prefix, and everything those
 *  descriptions point at. One read: a broker hands over all of it at once, and
 *  asking twice would be asking for a different moment. */
async function readAll(
    address: broker.BrokerAddress & { prefix: string }
): Promise<{ found: Announced[]; held: Map<string, string> }> {
    const configs = await speaking(() =>
        broker.readRetained(address, [
            // <prefix>/<component>/<object>/config and the deeper form with a node
            // between them, which is what a bridge speaking for several devices
            // publishes.
            `${address.prefix}/+/+/config`,
            `${address.prefix}/+/+/+/config`
        ])
    );

    const found: Announced[] = [];
    const topics = new Set<string>();
    for (const [topic, raw] of configs) {
        const component = topic.split("/")[1] ?? "";
        const kind = COMPONENT_KINDS[component];
        if (!kind) continue;
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw) as unknown;
        } catch {
            continue;
        }
        // Zigbee2MQTT writes `"name": null` for a device's main entity.
        if (parsed && typeof parsed === "object") {
            parsed = Object.fromEntries(
                Object.entries(parsed).filter(([, value]) => value !== null)
            );
        }
        const config = configSchema.safeParse(parsed);
        if (!config.success) continue;
        const state = pick(config.data, "state_topic", "stat_t");
        const command = pick(config.data, "command_topic", "cmd_t");
        const unit = unitOf(config.data);
        if (!wanted(component, config.data, unit)) continue;
        // Something that is only read needs a state topic, something offered
        // needs a command topic, and something worked needs both - but for a
        // siren, which may never say what it is doing.
        if (kind === "equipment") {
            if (!command || (component === "select" && !config.data.options?.length)) continue;
        } else {
            if (kind !== "sensor" && !command) continue;
            if (!state && component !== "siren") continue;
        }
        found.push({ id: idOf(config.data, topic), kind, component, config: config.data, unit });
        if (state) topics.add(state);
        for (const entry of availabilityOf(config.data)) topics.add(entry.topic);
    }

    const held =
        topics.size > 0
            ? await speaking(() => broker.readRetained(address, [...topics]))
            : new Map<string, string>();
    // What was heard since the broker last retained anything is newer.
    for (const topic of topics) {
        const live = heard.get(heardKey(address, topic));
        if (live !== undefined) held.set(topic, live);
    }
    return { found, held };
}

function unitOf(config: Config): string | null {
    const ids = config.device?.identifiers;
    return (Array.isArray(ids) ? ids[0] : ids) ?? null;
}

/**
 * Whether an entity is one somebody would want listed. A bridge also announces
 * what it keeps to itself: signal strength, battery voltage, its own restart
 * button, and settings marked as configuration.
 */
function wanted(component: string, config: Config, unit: string | null): boolean {
    if (!["sensor", "binary_sensor", "button", "select"].includes(component)) return true;
    if (config.enabled_by_default === false) return false;
    if (component === "button" || component === "select") {
        return !config.entity_category && !unit?.startsWith("zigbee2mqtt_bridge");
    }
    if (config.entity_category === "config") return false;
    const word = pick(config, "device_class", "dev_cla");
    return !(
        config.entity_category === "diagnostic" &&
        (word === "voltage" || word === "signal_strength")
    );
}

function isBattery(entry: Announced): boolean {
    return entry.kind === "sensor" && pick(entry.config, "device_class", "dev_cla") === "battery";
}

interface Battery {
    percent: number | null;
    critical: boolean;
}

/** What each physical device says about its battery, from the entities that
 *  only say that. */
function batteriesOf(found: readonly Announced[], held: Map<string, string>): Map<string, Battery> {
    const out = new Map<string, Battery>();
    for (const entry of found) {
        if (!entry.unit || !isBattery(entry)) continue;
        const state = pick(entry.config, "state_topic", "stat_t");
        // Read as it was published, not as the words a row draws.
        const raw = readingOf(entry.config, "sensor", state ? held.get(state) : undefined)?.value;
        if (raw === undefined) continue;
        const battery = out.get(entry.unit) ?? { percent: null, critical: false };
        if (entry.component === "binary_sensor") {
            battery.critical ||= raw === payload(entry.config.payload_on ?? entry.config.pl_on, "ON");
        } else {
            const percent = Number(raw);
            if (Number.isFinite(percent) && percent >= 0 && percent <= 100) {
                battery.percent = Math.round(percent);
                battery.critical ||= percent <= LOW_BATTERY_PERCENT;
            }
        }
        out.set(entry.unit, battery);
    }
    return out;
}

function modelOf(config: Config): string | null {
    return (
        [config.device?.manufacturer, config.device?.model].filter(Boolean).join(" ").trim() || null
    );
}

/** The words of an entity, as the settings row lists them: the property its
 *  command topic ends in, or its name. */
function propertyKey(entry: Announced): string {
    const last = pick(entry.config, "command_topic", "cmd_t")?.split("/").at(-1);
    const key = last && last !== "set" ? last : (entry.config.name ?? entry.component);
    return key.slice(0, 80);
}

function pressOf(config: Config): string {
    return payload(config.payload_press, "PRESS");
}

function controlsId(entry: Announced): string {
    return `controls:${entry.unit ?? entry.id}`;
}

/** The buttons and choices of one device, as one row. */
function controlsSnapshot(
    externalId: string,
    entries: readonly Announced[],
    held: Map<string, string>
): DeviceSnapshot {
    const first = entries[0]!;
    let unheard = false;
    const properties = entries.map((entry) => {
        const select = entry.component === "select";
        const state = select ? pick(entry.config, "state_topic", "stat_t") : null;
        if (state && !held.has(state)) unheard = true;
        const current = state
            ? (readingOf(entry.config, "sensor", held.get(state))?.value ?? null)
            : null;
        const choices = select ? entry.config.options! : [pressOf(entry.config)];
        return {
            id: entry.id.slice(0, 200),
            sub: null,
            resource: entry.component,
            key: propertyKey(entry),
            location: null,
            located: false,
            type: "enum",
            readable: Boolean(state),
            writable: true,
            choices,
            range: null,
            unit: null,
            value: current !== null && choices.includes(current) ? current : null
        };
    });
    return {
        externalId,
        kind: "equipment",
        name: first.config.device?.name?.trim() || nameOf(first.config, externalId),
        model: modelOf(first.config),
        firmware: first.config.device?.sw_version?.trim() || null,
        state: "unknown",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: onlineOf(first.config, held),
        profile: profileView({ type: "", power: null, headline: null, properties }),
        ...(unheard ? { unheard: true } : {})
    };
}

function toSnapshot(
    entry: Announced,
    held: Map<string, string>,
    battery: Battery | undefined
): DeviceSnapshot {
    const state = pick(entry.config, "state_topic", "stat_t");
    const online = onlineOf(entry.config, held);
    const raw = state ? held.get(state) : undefined;
    // A sensor whose bridge cannot reach it keeps its last reading rather than
    // losing it: what a thermometer said an hour ago is still what it said, and
    // the row already says the bridge has lost it.
    const reading = entry.kind === "sensor" ? readingOf(entry.config, entry.component, raw) : null;
    // A device that only says its battery is its own battery.
    const own =
        isBattery(entry) && entry.component === "sensor" && reading ? Number(reading.value) : null;
    return {
        externalId: entry.id,
        kind: entry.kind,
        name: nameOf(entry.config, state ?? entry.id),
        model: modelOf(entry.config),
        firmware: entry.config.device?.sw_version?.trim() || null,
        // A device the bridge says it cannot reach has no state worth drawing:
        // what it was doing when it last answered is not what it is doing.
        // A sensor has no state to be in. Its reading is what it has, and
        // borrowing the word a lock uses would put "Not answering" beside a
        // perfectly good temperature.
        state:
            entry.kind === "sensor"
                ? "unknown"
                : online
                  ? stateOf(entry.config, raw, entry.kind)
                  : "unknown",
        doorState: "none",
        batteryPercent: battery?.percent ?? (own !== null && Number.isFinite(own) ? own : null),
        batteryCritical: battery?.critical ?? false,
        online,
        value: reading?.value ?? null,
        unit: reading?.unit ?? null,
        ...(state && raw === undefined ? { unheard: true } : {})
    };
}

/** One row per entity worked or read, and one per device for what it offers. A
 *  battery is said on its device's rows where the device has any other. */
function snapshotsOf(found: readonly Announced[], held: Map<string, string>): DeviceSnapshot[] {
    const batteries = batteriesOf(found, held);
    const measured = new Set(
        found
            .filter((entry) => entry.kind !== "equipment" && !isBattery(entry))
            .map((entry) => entry.unit)
    );
    const controls = new Map<string, Announced[]>();
    const rows: DeviceSnapshot[] = [];
    for (const entry of found) {
        if (entry.kind === "equipment") {
            const id = controlsId(entry);
            controls.set(id, [...(controls.get(id) ?? []), entry]);
            continue;
        }
        if (entry.unit && isBattery(entry) && measured.has(entry.unit)) continue;
        rows.push(toSnapshot(entry, held, entry.unit ? batteries.get(entry.unit) : undefined));
    }
    for (const [id, entries] of controls) rows.push(controlsSnapshot(id, entries, held));
    return rows;
}

/** The rows an entity's messages are about. */
function rowsOf(found: readonly Announced[], entry: Announced): string[] {
    if (entry.kind === "equipment") return [controlsId(entry)];
    if (entry.unit && isBattery(entry)) {
        return found
            .filter((other) => other.unit === entry.unit && other.kind !== "equipment")
            .map((other) => other.id);
    }
    return [entry.id];
}
async function publishTo(
    address: ReturnType<typeof brokerOf>,
    found: Awaited<ReturnType<typeof readAll>>["found"],
    { device, action, command }: DeviceWrite
): Promise<void> {
    const chosen =
        command && "setting" in command && command.setting === "profile" ? command : null;
    const entry = found.find((candidate) =>
        candidate.kind === "equipment"
            ? controlsId(candidate) === device.externalId &&
              candidate.id.slice(0, 200) === chosen?.property
            : candidate.id === device.externalId
    );
    if (!entry) {
        throw new DriverError(
            "That device is no longer announcing itself on the broker",
            "refused"
        );
    }
    const topic = pick(entry.config, "command_topic", "cmd_t");
    if (!topic) throw new DriverError("That device published no way to work it", "refused");

    const offered =
        entry.kind !== "equipment" || !chosen
            ? null
            : entry.component === "button"
              ? pressOf(entry.config)
              : (entry.config.options?.find((option) => option === chosen.value) ?? null);

    const say =
        entry.kind === "equipment"
            ? offered
            : entry.kind === "lock"
            ? action === "lock"
                ? (entry.config.payload_lock ?? "LOCK")
                : action === "unlock" || action === "unlatch"
                  ? (entry.config.payload_unlock ?? "UNLOCK")
                  : null
            : action === "turn-on"
              ? payload(entry.config.payload_on ?? entry.config.pl_on, "ON")
              : action === "turn-off"
                ? payload(entry.config.payload_off ?? entry.config.pl_off, "OFF")
                : null;
    if (say === null) throw new HomeError("That device cannot be told to do that");

    await speaking(() => broker.publish(address, topic, say, { qos: 1, expirySeconds: 10 }));
}

/**
 * Say that somebody is listening, the way the convention's consumer does when it
 * starts: a bridge that hears it publishes every device's state again, which is
 * what fills in the readings nobody retained.
 */
function announceTo(address: ReturnType<typeof brokerOf>): void {
    const key = heardKey(address, address.prefix);
    if (Date.now() - (announced.get(key) ?? 0) < ANNOUNCE_EVERY_MS) return;
    announced.set(key, Date.now());
    void broker
        .publish(address, `${address.prefix}/status`, "online", { qos: 0 })
        .catch((error) => console.warn("places: the bridges could not be asked again:", error));
}

export const mqttDiscoveryDriver: DeviceDriver = {
    connection: MQTT_DISCOVERY,

    /**
     * Whether the broker is there, lets Polaris in, and has anything announcing
     * itself on it.
     *
     * The third is the one that goes wrong quietly: the address is right, the
     * password is right, and the bridge publishes under a different prefix or has
     * discovery switched off. Connecting to that would leave somebody with an
     * empty screen and no reason on it.
     */
    async verify(credentials) {
        const address = brokerOf(credentials);
        const { found } = await readAll(address);
        if (found.length === 0) {
            throw new DriverError(
                `Nothing on that broker is announcing itself under "${address.prefix}". Check that discovery is switched on in whatever publishes your devices, and that it uses this prefix.`,
                "refused"
            );
        }
    },

    async list(credentials) {
        const { found, held } = await readAll(brokerOf(credentials));
        return snapshotsOf(found, held);
    },

    /**
     * The state and availability topics of everything announced, from now on,
     * by the device each belongs to - and a description changing, which can be
     * anything, as a change nobody can name.
     */
    async listen(credentials, changed, signal) {
        const address = brokerOf(credentials);
        const { found } = await readAll(address);
        const owners = new Map<string, Set<string>>();
        for (const entry of found) {
            for (const topic of [
                pick(entry.config, "state_topic", "stat_t"),
                ...availabilityOf(entry.config).map((each) => each.topic)
            ]) {
                if (!topic) continue;
                const rows = owners.get(topic) ?? new Set<string>();
                for (const id of rowsOf(found, entry)) rows.add(id);
                owners.set(topic, rows);
            }
        }
        const descriptions = [`${address.prefix}/+/+/config`, `${address.prefix}/+/+/+/config`];
        await speaking(() =>
            broker.watchTopics(
                address,
                [...descriptions, ...owners.keys()],
                (topic, raw) => {
                    if (owners.has(topic)) remember(heardKey(address, topic), raw);
                    changed([...(owners.get(topic) ?? [])]);
                },
                signal,
                {
                    // A retained message is the broker's own newest word.
                    onRetained: (topic) => heard.delete(heardKey(address, topic)),
                    onReady: () => announceTo(address)
                }
            )
        );
    },

    /**
     * Say the thing on the topic the device itself named.
     *
     * Retained deliberately not: a command that stayed on the broker would be
     * replayed at whatever is listening the next time it connects, which for a
     * lock is a door opening because something was restarted.
     */
    // One reading of what is announced serves every write made together.
    batching: {
        hub: true,
        async send(credentials, writes) {
            const address = brokerOf(credentials);
            const { found } = await readAll(address);
            return byGroup(
                writes,
                positionsBy(writes, (write) => write.device.externalId),
                async (members) => {
                    const results: PromiseSettledResult<void>[] = [];
                    for (const write of members)
                        results.push((await asOne(1, () => publishTo(address, found, write)))[0]!);
                    return results;
                }
            );
        }
    },

    async act(credentials, device, action, command) {
        const address = brokerOf(credentials);
        const { found } = await readAll(address);
        await publishTo(address, found, { device, action, command });
    }
};
