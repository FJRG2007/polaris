/**
 * Roughly where this Polaris reaches the internet from: its public address, as
 * the host already detects it, located by the one IP location engine. An answer
 * that names a town and no coordinates is placed with the same place search the
 * app's forms use.
 *
 * Kept for a day per address, and a miss for ten minutes, so a screen that polls
 * costs no lookup.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { searchPlaces } from "./geocoding";

const KEEP_MS = 24 * 60 * 60_000;
const KEEP_FAILED_MS = 10 * 60_000;

export interface ServerSpot {
    /** The town's name, or empty when the location answer names none. */
    readonly name: string;
    readonly latitude: number;
    readonly longitude: number;
}

let kept: { ip: string; at: number; spot: ServerSpot | null } | null = null;

async function find(ip: string): Promise<ServerSpot | null> {
    const at = await host.geoip.locate(ip);
    const name = at.city ?? "";
    if (at.latitude !== null && at.longitude !== null) {
        return { name, latitude: at.latitude, longitude: at.longitude };
    }
    if (!name || !at.countryCode) return null;
    // A town name alone is shared by many places: only the answer's country will do,
    // and its region first.
    const found = ((await searchPlaces(name, "en")) ?? []).filter(
        (place) => place.countryCode === at.countryCode
    );
    const match =
        found.find((place) => at.region && place.detail.startsWith(at.region)) ?? found[0];
    return match ? { name, latitude: match.latitude, longitude: match.longitude } : null;
}

/** The server's approximate location, or null when it cannot be told. */
export async function serverSpot(now = Date.now()): Promise<ServerSpot | null> {
    try {
        const ip = await host.networkService.networkPublicIp();
        if (!ip) return null;
        const last = kept;
        if (last && last.ip === ip && now - last.at < (last.spot ? KEEP_MS : KEEP_FAILED_MS)) {
            return last.spot;
        }
        const spot = await find(ip);
        kept = { ip, at: now, spot };
        return spot;
    } catch (caught) {
        console.error("polaris: this server's location could not be told:", caught);
        return null;
    }
}

/** Forget the kept answer. For tests. */
export function forgetServerSpot(): void {
    kept = null;
}
