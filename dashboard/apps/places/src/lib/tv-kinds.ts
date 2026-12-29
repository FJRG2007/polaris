/**
 * A television as a device: what it reports, and what it can be told.
 *
 * Whatever the make - a TCL on Google TV, a Roku TV - a TV is read as a profile
 * document (`profile-kinds`): its power, volume, mute, which app is open and what
 * is playing. That is what lets it be stored with no new column and drawn by
 * everything that already draws a switched appliance. What it is told is not a
 * setting but a remote: a key pressed, an app opened. Those are `press` and
 * `launch` here, in the words of a remote, and each driver translates them once.
 *
 * Pure and client-safe, like `device-kinds`, which re-exports it.
 */

import { z } from "zod";
import {
    POWER_OFF,
    POWER_ON,
    PROFILE_LIMITS,
    type ProfileProperty,
    type ProfileView
} from "./profile-kinds";

/** The keys of a remote, as every make is asked for them. Inputs are keys too:
 *  the TV is told which one to show, which is what a remote's button does. */
export const TV_KEYS = [
    "home",
    "back",
    "up",
    "down",
    "left",
    "right",
    "ok",
    "menu",
    "play_pause",
    "rewind",
    "forward",
    "volume_up",
    "volume_down",
    "mute",
    "channel_up",
    "channel_down",
    "input_tv",
    "input_hdmi1",
    "input_hdmi2",
    "input_hdmi3",
    "input_hdmi4",
    "input_pick",
    "stop",
    "next",
    "previous",
    "replay",
    "search",
    "enter",
    "backspace",
    "info",
    "guide",
    "captions",
    "settings",
    "last_channel",
    "find_remote",
    "red",
    "green",
    "yellow",
    "blue",
    "num_0",
    "num_1",
    "num_2",
    "num_3",
    "num_4",
    "num_5",
    "num_6",
    "num_7",
    "num_8",
    "num_9",
    // Opens the TV's own assistant, listening through its remote.
    "assistant"
] as const;
export type TvKey = (typeof TV_KEYS)[number];

/** The keys every TV was asked for before drivers said which ones they have. A
 *  profile read by an older version, or through an older dashboard, lists none,
 *  and gets these. */
export const TV_BASE_KEYS: readonly TvKey[] = TV_KEYS.slice(0, TV_KEYS.indexOf("input_pick"));

/** The longest text typed into a TV at once. */
export const TV_TEXT_MAX = 200;

/** The most times one command presses a key, as a volume turned by a knob does. */
export const TV_PRESS_MAX = 10;

/** Audio spoken to a TV, per step: base64 of up to 32 KiB of 16-bit PCM at
 *  8 kHz mono, two seconds. */
export const TV_AUDIO_RATE = 8000;
export const TV_AUDIO_BYTES_MAX = 32 * 1024;
const TV_AUDIO_BASE64_MAX = Math.ceil(TV_AUDIO_BYTES_MAX / 3) * 4;

/** The inputs a TV can be put on, as keys. */
export const TV_INPUT_KEYS = [
    "input_tv",
    "input_hdmi1",
    "input_hdmi2",
    "input_hdmi3",
    "input_hdmi4"
] as const;

export const tvCommandSchema = z.union([
    z.object({ action: z.literal("press"), key: z.enum(TV_KEYS), times: z.number().int().min(1).max(TV_PRESS_MAX).optional() }),
    // Typed into the field the TV has focused. Never trimmed: a space is a
    // character somebody meant.
    z.object({ action: z.literal("press"), text: z.string().min(1).max(TV_TEXT_MAX) }),
    // Talking to it: its voice search opened, spoken into, and closed.
    z.object({ action: z.literal("press"), voice: z.enum(["start", "end"]) }),
    z.object({
        action: z.literal("press"),
        audio: z
            .string()
            .min(4)
            .max(TV_AUDIO_BASE64_MAX)
            .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    }),
    z.object({ action: z.literal("launch"), app: z.string().trim().min(1).max(60) })
]);
export type TvCommand = z.infer<typeof tvCommandSchema>;

/** The ids of the properties a TV's profile carries. */
export const TV_PROPERTY = {
    power: "power",
    volume: "volume",
    muted: "muted",
    app: "app",
    playing: "playing",
    playback: "playback",
    /** What its remote has: key names, and `text` where it can be typed into. */
    keys: "keys"
} as const;

const TEXT_CHOICE = "text";
const VOICE_CHOICE = "voice";

/** An app's name as the word a command and a profile use for it: `Prime Video`
 *  is `prime_video`. Letters and digits only, so it is also a catalog key. */
export function appSlug(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

/** What a driver read off a TV. */
export interface TvReading {
    /** Null when the make did not say. */
    readonly on: boolean | null;
    readonly volume: { readonly level: number; readonly max: number } | null;
    readonly muted: boolean | null;
    /** The apps it can open, by name. */
    readonly apps: readonly string[];
    /** The open app's name, or null on the home screen. */
    readonly app: string | null;
    /** What the open app is, in words, when it is not one of `apps`. */
    readonly playing: string | null;
    /** Play or pause, where the TV says. */
    readonly playback?: string | null;
    /** The keys it acts on; absent from a dashboard too old to say. */
    readonly keys?: readonly string[];
    /** Whether text can be typed into it. */
    readonly text?: boolean;
    /** Whether it takes a voice search spoken into the phone. */
    readonly voice?: boolean;
}

function property(
    id: string,
    type: ProfileProperty["type"],
    rest: Partial<ProfileProperty> & Pick<ProfileProperty, "readable" | "writable">
): ProfileProperty {
    return {
        id,
        sub: null,
        resource: "tv",
        key: id,
        location: null,
        located: false,
        type,
        choices: [],
        range: null,
        unit: null,
        value: null,
        ...rest
    };
}

/** The profile a reading is stored as. */
export function tvProfile(reading: TvReading): ProfileView {
    const open = reading.app ? appSlug(reading.app) : "";
    // A profile holds only so many choices; a Roku can have more channels, and
    // the open one is kept among them.
    const all = [...new Set(reading.apps.map(appSlug).filter(Boolean))];
    const slugs = all.slice(0, PROFILE_LIMITS.choices);
    if (all.includes(open) && !slugs.includes(open)) slugs[slugs.length - 1] = open;
    return {
        type: "TV",
        power: TV_PROPERTY.power,
        headline: null,
        properties: [
            property(TV_PROPERTY.power, "enum", {
                readable: true,
                writable: true,
                choices: [POWER_ON, POWER_OFF],
                value: reading.on === null ? null : reading.on ? POWER_ON : POWER_OFF
            }),
            ...(reading.volume
                ? [
                      property(TV_PROPERTY.volume, "range", {
                          readable: true,
                          writable: false,
                          range: { min: 0, max: Math.max(1, reading.volume.max), step: 1 },
                          value: Math.min(reading.volume.level, Math.max(1, reading.volume.max))
                      })
                  ]
                : []),
            ...(reading.muted === null
                ? []
                : [
                      property(TV_PROPERTY.muted, "boolean", {
                          readable: true,
                          writable: false,
                          value: reading.muted
                      })
                  ]),
            ...(slugs.length > 0
                ? [
                      property(TV_PROPERTY.app, "enum", {
                          readable: true,
                          writable: true,
                          choices: slugs,
                          value: slugs.includes(open) ? open : null
                      })
                  ]
                : []),
            ...(reading.keys
                ? [
                      property(TV_PROPERTY.keys, "enum", {
                          readable: false,
                          writable: false,
                          // The capabilities first: a long key list must not push them out.
                          choices: [
                              ...(reading.text ? [TEXT_CHOICE] : []),
                              ...(reading.voice ? [VOICE_CHOICE] : []),
                              ...reading.keys
                          ].slice(0, PROFILE_LIMITS.choices)
                      })
                  ]
                : []),
            ...(reading.playback
                ? [
                      property(TV_PROPERTY.playback, "string", {
                          readable: true,
                          writable: false,
                          value: reading.playback
                      })
                  ]
                : []),
            ...(reading.playing
                ? [
                      property(TV_PROPERTY.playing, "string", {
                          readable: true,
                          writable: false,
                          value: reading.playing.slice(0, 200)
                      })
                  ]
                : [])
        ]
    };
}

/** The app a `launch` names, by its slug in the profile, or null when this TV
 *  has not listed it. The name is as the driver listed it, for a make that
 *  opens apps by id. */
export function appChoice(view: ProfileView | null | undefined, wanted: string): string | null {
    const app = view?.properties.find((entry) => entry.id === TV_PROPERTY.app);
    const slug = appSlug(wanted);
    return app?.choices.find((choice) => choice === slug) ? slug : null;
}

/** The slug the "Polaris TV" button launches. */
export const POLARIS_TV_SLUG = appSlug("Polaris TV");

/** What this TV's remote has. */
export function tvRemoteOf(view: ProfileView | null | undefined): {
    keys: ReadonlySet<TvKey>;
    text: boolean;
    voice: boolean;
} {
    const listed = view?.properties.find((entry) => entry.id === TV_PROPERTY.keys)?.choices;
    if (!listed) return { keys: new Set(TV_BASE_KEYS), text: false, voice: false };
    return {
        keys: new Set(TV_KEYS.filter((key) => listed.includes(key))),
        text: listed.includes(TEXT_CHOICE),
        voice: listed.includes(VOICE_CHOICE)
    };
}

/** Why a remote command cannot go to this TV, or null when it can. */
export function tvCommandIssue(view: ProfileView | null, command: TvCommand): string | null {
    if (command.action === "press") {
        const remote = tvRemoteOf(view);
        if ("text" in command) return remote.text ? null : "That TV cannot be typed into";
        if ("voice" in command || "audio" in command)
            return remote.voice ? null : "That TV cannot be talked to";
        // Without a list the TV itself is the judge.
        const listed = view?.properties.some((entry) => entry.id === TV_PROPERTY.keys);
        return !listed || remote.keys.has(command.key) ? null : "That TV has no such key";
    }
    // Polaris's own TV app is not one the TV lists among its apps: whether it is
    // installed is only known by asking the TV to open it, which the driver does.
    if (appSlug(command.app) === POLARIS_TV_SLUG) return null;
    if (!view) return "That TV has not said which apps it has yet";
    return appChoice(view, command.app) ? null : "That TV does not have that app";
}

/** The profile once a command has landed: the app that was opened. A key
 *  changes nothing that can be known before the TV says so. */
export function applyTv(view: ProfileView, command: TvCommand): ProfileView {
    if (command.action !== "launch") return view;
    const slug = appChoice(view, command.app);
    if (!slug) return view;
    return {
        ...view,
        properties: view.properties.map((entry) =>
            entry.id === TV_PROPERTY.app ? { ...entry, value: slug } : entry
        )
    };
}

/** The volume as a share of its range, for a line of text. */
export function tvVolumePercent(view: ProfileView | null | undefined): number | null {
    const volume = view?.properties.find((entry) => entry.id === TV_PROPERTY.volume);
    if (!volume || typeof volume.value !== "number" || !volume.range) return null;
    return Math.round((volume.value / volume.range.max) * 100);
}

/** The profile after volume keys were pressed, or null when nothing it holds
 *  moved: the TV's own next reading is what settles it. */
export function afterTvPress(view: ProfileView | null | undefined, command: unknown): ProfileView | null {
    const parsed = tvCommandSchema.safeParse(command);
    if (!view || !parsed.success || !("key" in parsed.data)) return null;
    const { key, times = 1 } = parsed.data;
    const change = key === "volume_up" ? times : key === "volume_down" ? -times : 0;
    const volume = view.properties.find((entry) => entry.id === TV_PROPERTY.volume);
    if (!change || !volume?.range || typeof volume.value !== "number") return null;
    const value = Math.min(volume.range.max, Math.max(volume.range.min, volume.value + change));
    if (value === volume.value) return null;
    return { ...view, properties: view.properties.map((entry) => (entry === volume ? { ...entry, value } : entry)) };
}
