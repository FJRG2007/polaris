/**
 * Whether a TV is playing something from the apps that count. Pure.
 *
 * A Roku says play or pause. An Android TV only says which app is open, so there
 * the app being on screen counts as playing and leaving it as stopped.
 */

import { TV_PROPERTY } from "./tv-kinds";
import type { DeviceView } from "./device-kinds";

/** The streaming apps that count until somebody changes the list. */
export const DEFAULT_PLAYBACK_APPS = [
    "Netflix",
    "Prime Video",
    "Disney+",
    "HBO Max",
    "Max",
    "Apple TV+",
    "Movistar Plus+",
    "SkyShowtime"
] as const;

/** One spelling of an app: "Disney+", "Disney Plus" and `disney-plus` are one. */
export function appKey(name: string): string {
    return name
        .toLowerCase()
        .replaceAll("+", "plus")
        .replace(/[^a-z0-9]/g, "")
        .replace(/(plus)+$/, "");
}

export interface TvState {
    /** The open app as the TV names it, or empty on the home screen. */
    readonly app: string;
    /** Whether the TV says play and pause itself. */
    readonly reportsPlayback: boolean;
}

export function tvState(device: DeviceView): TvState & { readonly playback: string } {
    const value = (id: string): string => {
        const found = device.profile?.properties.find((entry) => entry.id === id)?.value;
        return typeof found === "string" ? found : "";
    };
    const playback = value(TV_PROPERTY.playback);
    return {
        // An app the TV lists is in `app`; any other one only in `playing`.
        app: value(TV_PROPERTY.app) || value(TV_PROPERTY.playing),
        playback,
        reportsPlayback: playback !== ""
    };
}

/** Null when it cannot be told, which changes nothing. */
export function isPlaying(
    device: DeviceView | undefined,
    apps: readonly string[]
): boolean | null {
    if (!device || device.gone || !device.online) return null;
    if (device.state === "off") return false;
    const read = tvState(device);
    const open = appKey(read.app);
    if (!open || !apps.some((app) => appKey(app) === open)) return false;
    return read.reportsPlayback ? read.playback === "playing" : true;
}
