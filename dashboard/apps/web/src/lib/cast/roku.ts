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
    /** `PowerOn`, `Ready` (standby), `Headless`, `DisplayOff`. */
    readonly power: string;
}

const text = (value: unknown): string =>
    typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).trim() : "";

export function parseDeviceInfo(xml: string): RokuInfo | null {
    try {
        const info = (parser.parse(xml) as { "device-info"?: Record<string, unknown> })["device-info"];
        if (!info) return null;
        return {
            name: text(info["user-device-name"]) || text(info["friendly-device-name"]) || text(info["model-name"]) || "Roku",
            model: text(info["model-name"]),
            vendor: text(info["vendor-name"]),
            serial: text(info["serial-number"]),
            isTv: text(info["is-tv"]) === "true",
            power: text(info["power-mode"]) || "PowerOn"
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
    "play-pause": "Play",
    rewind: "Rev",
    forward: "Fwd",
    "volume-up": "VolumeUp",
    "volume-down": "VolumeDown",
    mute: "VolumeMute",
    "channel-up": "ChannelUp",
    "channel-down": "ChannelDown",
    "power-on": "PowerOn",
    "power-off": "PowerOff",
    "input-tv": "InputTuner",
    "input-hdmi1": "InputHDMI1",
    "input-hdmi2": "InputHDMI2",
    "input-hdmi3": "InputHDMI3",
    "input-hdmi4": "InputHDMI4"
};

const base = (address: string): string => `http://${address}:${ROKU_PORT}`;

async function get(address: string, path: string): Promise<string> {
    const response = await fetch(`${base(address)}${path}`, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`The Roku refused ${path} (HTTP ${response.status})`);
    return response.text();
}

async function post(address: string, path: string): Promise<void> {
    const response = await fetch(`${base(address)}${path}`, { method: "POST", signal: AbortSignal.timeout(4000) });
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
    async key(address: string, key: string): Promise<void> {
        const named = ROKU_KEYS[key];
        if (!named) throw new Error("That key is not one this TV has");
        await post(address, `/keypress/${named}`);
    },
    async launch(address: string, appId: string): Promise<void> {
        if (!/^\d+$/.test(appId)) throw new Error("That is not an app id");
        await post(address, `/launch/${appId}`);
    }
};
