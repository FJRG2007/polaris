/**
 * Roku's External Control Protocol (ECP): plain HTTP on port 8060.
 *
 * `GET /query/device-info` says what it is and whether it is on, `GET
 * /query/apps` and `/query/active-app` list and name apps, `POST
 * /keypress/<Key>` is the remote and `POST /launch/<id>` opens an app. TCL's
 * Roku TVs answer all of it. Parsing is pure; the calls are thin fetches.
 */

import { XMLParser } from "fast-xml-parser";

export const ROKU_PORT = 8060;

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" });

export interface RokuInfo {
    readonly name: string;
    readonly model: string;
    readonly vendor: string;
    readonly serial: string;
    readonly isTv: boolean;
    readonly findRemote: boolean;
    /** `PowerOn`, `Ready` (standby), `Headless`, `DisplayOff`. */
    readonly power: string;
}

const text = (value: unknown): string =>
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? String(value).trim()
        : "";

export function parseDeviceInfo(xml: string): RokuInfo | null {
    try {
        const info = (parser.parse(xml) as { "device-info"?: Record<string, unknown> })[
            "device-info"
        ];
        if (!info) return null;
        return {
            name:
                text(info["user-device-name"]) ||
                text(info["friendly-device-name"]) ||
                text(info["model-name"]) ||
                "Roku",
            model: text(info["model-name"]),
            vendor: text(info["vendor-name"]),
            serial: text(info["serial-number"]),
            isTv: text(info["is-tv"]) === "true",
            power: text(info["power-mode"]) || "PowerOn",
            findRemote: text(info["supports-find-remote"]) === "true"
        };
    } catch {
        return null;
    }
}

export interface RokuApp {
    readonly id: string;
    readonly name: string;
}

export function parseApps(xml: string): RokuApp[] {
    try {
        const raw = (parser.parse(xml) as { apps?: { app?: unknown } }).apps?.app;
        const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
        return list
            .map((app) => {
                const entry = app as Record<string, unknown>;
                return { id: text(entry["@id"]), name: text(entry["#text"]) };
            })
            .filter((app) => /^\d+$/.test(app.id) && app.name);
    } catch {
        return [];
    }
}

/** The active app's id, or null on the home screen. */
export function parseActiveApp(xml: string): string | null {
    try {
        const app = (parser.parse(xml) as { "active-app"?: { app?: unknown } })["active-app"]?.app;
        const entry = (typeof app === "object" && app ? app : {}) as Record<string, unknown>;
        const id = text(entry["@id"]);
        return /^\d+$/.test(id) ? id : null;
    } catch {
        return null;
    }
}

export type RokuPlayback = "playing" | "paused" | "stopped";

/** What the media player says it is doing, or null when the answer has none. */
export function parseMediaPlayer(xml: string): RokuPlayback | null {
    try {
        const player = (parser.parse(xml) as { player?: Record<string, unknown> }).player;
        const state = player ? text(player["@state"]) : "";
        if (state === "play") return "playing";
        if (state === "pause") return "paused";
        return state === "close" || state === "stop" || state === "none" ? "stopped" : null;
    } catch {
        return null;
    }
}

/** What ECP calls each of Polaris's remote keys. */
export const ROKU_KEYS: Readonly<Record<string, string>> = {
    home: "Home",
    back: "Back",
    up: "Up",
    down: "Down",
    left: "Left",
    right: "Right",
    ok: "Select",
    menu: "Info",
    play_pause: "Play",
    rewind: "Rev",
    forward: "Fwd",
    volume_up: "VolumeUp",
    volume_down: "VolumeDown",
    mute: "VolumeMute",
    channel_up: "ChannelUp",
    channel_down: "ChannelDown",
    power_on: "PowerOn",
    power_off: "PowerOff",
    input_tv: "InputTuner",
    input_hdmi1: "InputHDMI1",
    input_hdmi2: "InputHDMI2",
    input_hdmi3: "InputHDMI3",
    input_hdmi4: "InputHDMI4",
    replay: "InstantReplay",
    search: "Search",
    enter: "Enter",
    backspace: "Backspace",
    find_remote: "FindRemote"
};

/** Keys only a Roku that is itself a TV acts on: a stick or box has no speaker,
 *  tuner or inputs of its own. */
export const ROKU_TV_ONLY: ReadonlySet<string> = new Set([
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
]);

const base = (address: string): string => `http://${address}:${ROKU_PORT}`;

async function get(address: string, path: string): Promise<string> {
    const response = await fetch(`${base(address)}${path}`, { signal: AbortSignal.timeout(4000) });
    if (response.status === 403) throw new RokuRestricted();
    if (!response.ok) throw new Error(`The Roku refused ${path} (HTTP ${response.status})`);
    return response.text();
}

/** A Roku set to refuse control from the network. Only its own settings can
 *  change that, so it is said in the words its menu uses. */
export class RokuRestricted extends Error {
    constructor() {
        super(
            "This Roku refuses remote control. On the TV: Settings, System, Advanced system settings, Control by mobile apps, Network access."
        );
    }
}

async function post(address: string, path: string): Promise<void> {
    const response = await fetch(`${base(address)}${path}`, {
        method: "POST",
        signal: AbortSignal.timeout(4000)
    });
    if (response.status === 403) throw new RokuRestricted();
    if (!response.ok) throw new Error(`The Roku refused ${path} (HTTP ${response.status})`);
}

export const roku = {
    async info(address: string): Promise<RokuInfo | null> {
        return parseDeviceInfo(await get(address, "/query/device-info"));
    },
    async apps(address: string): Promise<RokuApp[]> {
        return parseApps(await get(address, "/query/apps"));
    },
    async active(address: string): Promise<string | null> {
        return parseActiveApp(await get(address, "/query/active-app"));
    },
    async playback(address: string): Promise<RokuPlayback | null> {
        return parseMediaPlayer(await get(address, "/query/media-player"));
    },
    async key(address: string, key: string): Promise<void> {
        const named = ROKU_KEYS[key];
        if (!named) throw new Error("That key is not one this TV has");
        await post(address, `/keypress/${named}`);
    },
    /** Types into the focused field, one `Lit_` key press per character. */
    async type(address: string, value: string): Promise<void> {
        for (const character of value)
            await post(address, `/keypress/Lit_${encodeURIComponent(character)}`);
    },
    async launch(address: string, appId: string): Promise<void> {
        if (!/^\d+$/.test(appId)) throw new Error("That is not an app id");
        await post(address, `/launch/${appId}`);
    }
};
