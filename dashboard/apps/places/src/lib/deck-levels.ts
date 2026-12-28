/**
 * Every number a Places device can be moved by, read from what the device says
 * it has: brightness, warmth, temperature, humidity, fan speed, a TV's or a
 * speaker's volume, and any writable range of a self-describing appliance's
 * profile. One list serves a knob, a +/- key and a mute-or-switch key, so a new
 * driver that declares a range is dialable with nothing added here.
 *
 * Reads a `places_devices` row and answers what `places_device_control` takes.
 *
 * Server-only.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import { TV_PRESS_MAX } from "./tv-kinds";
import { placesCatalogs } from "../../messages";
import { profileWord, propertyLabel } from "./profile-kinds";
import { wordsFor, type Locale, type LocaleWords } from "@polaris/core";

const range = { min: z.number(), max: z.number(), step: z.number().positive() };

export const levelRow = z
    .object({
        id: z.string(),
        name: z.string(),
        kind: z.string().nullish(),
        state: z.string().nullish(),
        online: z.boolean(),
        gone: z.enum(["away", "back"]).nullish(),
        actions: z.array(z.string()).default([]),
        volume: z.object({ level: z.number(), max: z.number().positive(), muted: z.boolean() }).nullish(),
        climate: z
            .object({ ...range, target: z.number().nullable(), fan: z.string().nullish(), fans: z.array(z.string()).default([]) })
            .passthrough()
            .nullish(),
        air: z
            .object({
                speed: z.string().nullish(),
                speeds: z.array(z.string()).default([]),
                humidity: z.object({ ...range, target: z.number().nullable() }).nullish()
            })
            .passthrough()
            .nullish(),
        light: z
            .object({
                brightness: z.object({ level: z.number().nullable() }).nullish(),
                temperature: z.object({ kelvin: z.number().nullable(), min: z.number(), max: z.number() }).nullish()
            })
            .passthrough()
            .nullish(),
        /** The writable ranges of its profile. */
        levels: z
            .array(
                z.object({
                    ...range,
                    property: z.string(),
                    key: z.string(),
                    sub: z.string().nullish(),
                    location: z.string().nullish(),
                    value: z.number().nullable(),
                    unit: z.string().nullish()
                })
            )
            .nullish()
    })
    .passthrough();

export type LevelRow = z.infer<typeof levelRow>;

const levelRows = z.object({ devices: z.array(levelRow) });

/** A command for `places_device_control`, without the device. */
type Command = Record<string, unknown>;

export interface LevelControl {
    /** Stable within its device. */
    readonly key: string;
    readonly label: string;
    readonly value: number | null;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly unit: string;
    /** Whether what a push flips is on: sound not muted, or the device on. */
    readonly on: boolean | undefined;
    /** What a push does: mute or unmute for a volume, on or off otherwise. */
    readonly pushes: "mute" | "power" | null;
    /** Move to a number; null when nothing needs sending. */
    readonly set: (value: number) => Command | null;
    /** Make the push land on `to`, or flip it. */
    readonly push: (to?: boolean) => Command | null;
}

type Flip = Pick<LevelControl, "on" | "pushes" | "push">;

const WORDS = {
    brightness: { "en-US": "Brightness", "es-ES": "Brillo" },
    warmth: { "en-US": "Warmth", "es-ES": "Tono" },
    temperature: { "en-US": "Temperature", "es-ES": "Temperatura" },
    humidity: { "en-US": "Humidity", "es-ES": "Humedad" },
    fan: { "en-US": "Fan speed", "es-ES": "Ventilador" },
    volume: { "en-US": "Volume", "es-ES": "Volumen" }
} satisfies Record<string, LocaleWords>;

/** The longest property id kept readable in a saved key. */
const KEY_ID_MAX = 30;

/** A profile property as a key: short enough for a saved setting. */
function profileKey(id: string): string {
    return id.length <= KEY_ID_MAX ? `p:${id}` : `h:${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}

/** A number on a range's own grid and inside it. */
export function onGrid(value: number, grid: { min: number; max: number; step: number }): number {
    const last = Math.floor((grid.max - grid.min) / grid.step + 1e-9);
    const steps = Math.min(last, Math.max(0, Math.round((value - grid.min) / grid.step)));
    return Number((grid.min + steps * grid.step).toFixed(6));
}

function unitOf(unit: string | null | undefined): string {
    if (!unit) return "";
    return unit === "C" || unit === "F" ? "°" : unit.length <= 3 ? unit : "";
}

/** Every level of one device, in the reader's language; volume first. */
export function deviceLevels(device: LevelRow, locale: Locale): LevelControl[] {
    const takes = (action: string) => device.actions.includes(action);
    const on = device.state === "on" ? true : device.state === "off" ? false : undefined;
    const switchable = takes("turn-on") && takes("turn-off");
    const power: Flip = {
        on,
        pushes: switchable ? "power" : null,
        push: (to) => (switchable ? { action: (to ?? !on) ? "turn-on" : "turn-off" } : null)
    };
    const found: LevelControl[] = [];
    const add = (
        key: string,
        label: string,
        grid: { value: number | null; min: number; max: number; step: number; unit: string },
        set: (value: number) => Command,
        flip: Flip = power
    ) => {
        if (grid.max <= grid.min) return;
        found.push({
            key,
            label,
            ...grid,
            ...flip,
            set: (value) => {
                const next = onGrid(value, grid);
                return next === grid.value ? null : set(next);
            }
        });
    };
    const profile = (property: string, value: unknown) => ({ action: "set-option", property, value });
    const muted = device.volume?.muted === true;

    // A TV takes no number, only its remote's keys.
    if (device.kind === "tv" && device.volume && takes("press")) {
        const current = device.volume.level;
        add(
            "volume",
            wordsFor(WORDS.volume, locale),
            { value: current, min: 0, max: device.volume.max, step: 1, unit: "" },
            (value) => ({
                action: "press",
                key: value > current ? "volume_up" : "volume_down",
                times: Math.min(TV_PRESS_MAX, Math.abs(value - current))
            }),
            // The remote has one mute key, so asking for what it is sends nothing.
            { on: !muted, pushes: "mute", push: (to) => (to === !muted ? null : { action: "press", key: "mute" }) }
        );
    }

    const t = placesCatalogs.translator(locale, "places");
    for (const level of device.levels ?? []) {
        const volume = level.key === "volume";
        add(
            volume ? "volume" : profileKey(level.property),
            volume
                ? wordsFor(WORDS.volume, locale)
                : propertyLabel({ key: level.key, sub: level.sub ?? null, location: level.location ?? null }, t),
            { value: level.value, min: level.min, max: level.max, step: level.step, unit: unitOf(level.unit) },
            (value) => profile(level.property, value),
            volume
                ? { on: !muted, pushes: "mute", push: (to) => profile("muted", to === undefined ? !muted : !to) }
                : power
        );
    }

    const climate = device.climate;
    if (climate && takes("set-temperature")) {
        add(
            "temperature",
            wordsFor(WORDS.temperature, locale),
            { value: climate.target, min: climate.min, max: climate.max, step: climate.step, unit: "°" },
            (target) => ({ action: "set-temperature", target })
        );
    }

    const humidity = device.air?.humidity;
    if (humidity && takes("set-humidity")) {
        add(
            "humidity",
            wordsFor(WORDS.humidity, locale),
            { value: humidity.target, min: humidity.min, max: humidity.max, step: humidity.step, unit: "%" },
            (target) => ({ action: "set-humidity", target })
        );
    }

    // Fan speeds are words in an order, slowest first: the level is the
    // position. Automatic is no speed, so it reads as no number.
    const climateFans = climate?.fans.length ? climate.fans : null;
    const speeds = (climateFans ?? device.air?.speeds ?? []).filter((speed) => speed !== "auto");
    if (speeds.length > 1 && takes("set-fan")) {
        const at = speeds.indexOf(String(climateFans ? climate!.fan : device.air?.speed));
        add(
            "fan",
            wordsFor(WORDS.fan, locale),
            { value: at < 0 ? null : at + 1, min: 1, max: speeds.length, step: 1, unit: "" },
            (value) => ({ action: "set-fan", fan: speeds[value - 1] })
        );
    }

    const light = device.light;
    if (light?.brightness && takes("set-brightness")) {
        add(
            "brightness",
            wordsFor(WORDS.brightness, locale),
            { value: light.brightness.level, min: 1, max: 100, step: 1, unit: "%" },
            (level) => ({ action: "set-brightness", level })
        );
    }
    const white = light?.temperature;
    if (white && takes("set-color-temp")) {
        add(
            "warmth",
            wordsFor(WORDS.warmth, locale),
            { value: white.kelvin, min: white.min, max: white.max, step: 100, unit: "K" },
            (kelvin) => ({ action: "set-color-temp", kelvin })
        );
    }
    return found;
}

/** A saved target, `<device id>/<level key>`. */
export function readTarget(target: unknown): { deviceId: string; key: string } | null {
    const match = typeof target === "string" ? /^([0-9a-f-]{36})\/(.{1,60})$/i.exec(target) : null;
    return match ? { deviceId: match[1]!, key: match[2]! } : null;
}

/** The device and the level a target names, from a `places_devices` answer. */
export function findLevel(structured: unknown, target: unknown, locale: Locale) {
    const wanted = readTarget(target);
    const parsed = levelRows.safeParse(structured);
    const device = parsed.success && wanted ? parsed.data.devices.find((row) => row.id === wanted.deviceId) : undefined;
    const level = device && deviceLevels(device, locale).find((entry) => entry.key === wanted!.key);
    return { device, level };
}

/** Every level of every device, for a picker. */
export function levelChoices(structured: unknown, locale: Locale = "en-US") {
    const parsed = levelRows.safeParse(structured);
    if (!parsed.success) return [];
    return parsed.data.devices.flatMap((device) =>
        deviceLevels(device, locale).map((level) => ({
            value: `${device.id}/${level.key}`,
            label: `${device.name} - ${level.label}`
        }))
    );
}

/** One entry a device for what a push flips, for a mute or switch key. */
export function pushChoices(structured: unknown, locale: Locale = "en-US") {
    const parsed = levelRows.safeParse(structured);
    if (!parsed.success) return [];
    const t = placesCatalogs.translator(locale, "places");
    return parsed.data.devices.flatMap((device) => {
        const level = deviceLevels(device, locale).find((entry) => entry.pushes);
        if (!level) return [];
        const label = level.pushes === "mute" ? `${device.name} - ${profileWord("muted", t)}` : device.name;
        return [{ value: `${device.id}/${level.key}`, label }];
    });
}
