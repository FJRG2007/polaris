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
import { POWER_OFF, POWER_ON, PROFILE_LIMITS, type ProfileProperty, type ProfileView } from "./profile-kinds";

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
    "input_hdmi4"
] as const;
export type TvKey = (typeof TV_KEYS)[number];

/** The inputs a TV can be put on, as keys. */
export const TV_INPUT_KEYS = ["input_tv", "input_hdmi1", "input_hdmi2", "input_hdmi3", "input_hdmi4"] as const;

export const tvCommandSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("press"), key: z.enum(TV_KEYS) }),
    z.object({ action: z.literal("launch"), app: z.string().trim().min(1).max(60) })
]);
export type TvCommand = z.infer<typeof tvCommandSchema>;

/** The ids of the properties a TV's profile carries. */
export const TV_PROPERTY = {
    power: "power",
    volume: "volume",
    muted: "muted",
    app: "app",
    playing: "playing"
} as const;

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
                : [property(TV_PROPERTY.muted, "boolean", { readable: true, writable: false, value: reading.muted })]),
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
            ...(reading.playing ? [property(TV_PROPERTY.playing, "string", { readable: true, writable: false, value: reading.playing.slice(0, 200) })] : [])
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

/** Why a remote command cannot go to this TV, or null when it can. */
export function tvCommandIssue(view: ProfileView | null, command: TvCommand): string | null {
    if (command.action === "press") return null;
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
        properties: view.properties.map((entry) => (entry.id === TV_PROPERTY.app ? { ...entry, value: slug } : entry))
    };
}

/** The volume as a share of its range, for a line of text. */
export function tvVolumePercent(view: ProfileView | null | undefined): number | null {
    const volume = view?.properties.find((entry) => entry.id === TV_PROPERTY.volume);
    if (!volume || typeof volume.value !== "number" || !volume.range) return null;
    return Math.round((volume.value / volume.range.max) * 100);
}
