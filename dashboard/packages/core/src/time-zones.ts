/**
 * The time zones a picker offers and how one is found: every IANA zone the
 * runtime knows, each with its city, country, flag code and current UTC offset,
 * searched by any of them in the reader's language or English, accents ignored.
 */

import { ZONE_LINKS } from "./i18n/time-zone-links.js";
import { normalizeSearchText } from "./search-text.js";
import { countryOfTimeZone } from "./i18n/time-zone-countries.js";

/** Zones offered when the runtime cannot list them (an old browser or engine). */
const FALLBACK_ZONES = [
    "UTC",
    "Europe/London",
    "Europe/Madrid",
    "Europe/Berlin",
    "America/New_York",
    "America/Los_Angeles"
];

/** Languages a country is also found by, whatever the reader reads: a Spanish
 *  speaker on an English page still types "españa". */
const SEARCH_LOCALES = ["en", "es", "fr", "de", "it", "pt"];

export interface TimeZoneEntry {
    /** The IANA name, the value a form stores (`Europe/Madrid`). */
    readonly id: string;
    /** The place the zone is named after (`New York`). */
    readonly city: string;
    /** The ISO 3166-1 code of the zone's country, or null for UTC and others with none. */
    readonly country: string | null;
    /** The country's name in the reader's language, or "". */
    readonly countryName: string;
    /** Minutes east of UTC at the time the entries were built. */
    readonly offsetMinutes: number;
    /** `UTC+01:00`. */
    readonly offset: string;
    /** What a search is compared with, already normalized. */
    readonly haystack: string;
}

/** The zone the browser is in, `UTC` when it will not say. */
export function detectTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}

/** Whether the runtime knows `zone` as an IANA time zone. */
export function isTimeZone(zone: string): boolean {
    if (zone.trim() === "") return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

/** Every zone the runtime lists, in name order, with `UTC` always present. */
export function supportedTimeZones(): string[] {
    const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    let zones: string[] = [];
    try {
        zones = supported ? supported("timeZone") : [];
    } catch {
        zones = [];
    }
    if (zones.length === 0) zones = FALLBACK_ZONES;
    return zones.includes("UTC") ? zones : ["UTC", ...zones];
}

/** Minutes east of UTC that `zone` is at `at`. */
export function timeZoneOffsetMinutes(zone: string, at: Date = new Date()): number {
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            second: "numeric"
        }).formatToParts(at);
        const part = (type: string) => Number(parts.find((one) => one.type === type)?.value);
        const wall = Date.UTC(
            part("year"),
            part("month") - 1,
            part("day"),
            part("hour"),
            part("minute"),
            part("second")
        );
        return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
    } catch {
        return 0;
    }
}

/** `UTC+01:00`, `UTC-03:30`, `UTC+00:00`. */
export function formatUtcOffset(minutes: number): string {
    const sign = minutes < 0 ? "-" : "+";
    const abs = Math.abs(minutes);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The place a zone is named after: `America/Argentina/Buenos_Aires` is "Buenos Aires". */
export function timeZoneCity(zone: string): string {
    return (zone.split("/").pop() ?? zone).replace(/_/g, " ");
}

function displayNames(locale: string): Intl.DisplayNames | null {
    try {
        return new Intl.DisplayNames([locale], { type: "region" });
    } catch {
        return null;
    }
}

/** A country's name in a language, or "" when the runtime has none. */
function regionName(names: Intl.DisplayNames | null, code: string): string {
    try {
        return names?.of(code) ?? "";
    } catch {
        return "";
    }
}

/** The ways an offset is typed: `+01:00`, `+1`, `utc+1`, `gmt+01:00`. */
function offsetWords(minutes: number): string[] {
    const sign = minutes < 0 ? "-" : "+";
    const abs = Math.abs(minutes);
    const hours = Math.floor(abs / 60);
    const rest = String(abs % 60).padStart(2, "0");
    const padded = `${sign}${String(hours).padStart(2, "0")}:${rest}`;
    const short = rest === "00" ? `${sign}${hours}` : `${sign}${hours}:${rest}`;
    return [padded, short, `utc${padded}`, `utc${short}`, `gmt${padded}`, `gmt${short}`];
}

/**
 * Every zone in `zones` as a row: city, country in the reader's language,
 * offset at `at`, and the text a search reads. A zone is found by its name, its
 * city, its country in the reader's language or a few widely read ones, or its offset.
 */
export function timeZoneEntries(
    locale: string,
    zones: readonly string[] = supportedTimeZones(),
    at: Date = new Date()
): TimeZoneEntry[] {
    const reader = displayNames(locale);
    const others = SEARCH_LOCALES.map(displayNames);
    return zones.map((id) => {
        const city = timeZoneCity(id);
        const country = countryOfTimeZone(ZONE_LINKS[id] ?? id);
        const countryName = country ? regionName(reader, country) : "";
        const otherNames = country ? others.map((names) => regionName(names, country)) : [];
        const offsetMinutes = timeZoneOffsetMinutes(id, at);
        const haystack = normalizeSearchText(
            [
                id,
                id.replace(/\//g, " "),
                countryName,
                ...otherNames,
                country ?? "",
                ...offsetWords(offsetMinutes)
            ].join(" ")
        );
        return {
            id,
            city,
            country,
            countryName,
            offsetMinutes,
            offset: formatUtcOffset(offsetMinutes),
            haystack
        };
    });
}

/** Where a word sits in a row, lower being a better match: 0 the city starts with it. */
function rank(entry: TimeZoneEntry, word: string): number {
    if (normalizeSearchText(entry.city).startsWith(word)) return 0;
    if (entry.haystack.split(" ").some((one) => one.startsWith(word))) return 1;
    return 2;
}

/**
 * The entries left after typing: every typed word must be somewhere in the row,
 * and the ones that begin with what was typed come first. An empty search keeps
 * the order given.
 */
export function searchTimeZones(entries: readonly TimeZoneEntry[], query: string): TimeZoneEntry[] {
    const words = normalizeSearchText(query).split(" ").filter(Boolean);
    if (words.length === 0) return [...entries];
    const scored: { entry: TimeZoneEntry; score: number; at: number }[] = [];
    entries.forEach((entry, at) => {
        if (!words.every((word) => entry.haystack.includes(word))) return;
        scored.push({ entry, score: Math.max(...words.map((word) => rank(entry, word))), at });
    });
    return scored.sort((a, b) => a.score - b.score || a.at - b.at).map(({ entry }) => entry);
}
