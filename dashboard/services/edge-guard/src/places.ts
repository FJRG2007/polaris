/**
 * Which country and which network an address belongs to, for the rules that ask.
 *
 * Polaris writes the two databases beside the address list (`intel.ts`) and this holds
 * them in memory: no request waits on a disk or a network. A file is opened the first
 * time a rule asks and read again when it changes. Without one the answer is null, which
 * satisfies no condition in either direction.
 */

import { dirname, join } from "node:path";
import { Reader, type Response } from "mmdb-lib";
import { readFileSync, statSync } from "node:fs";
import { GEO_ASN_FILE, GEO_COUNTRY_FILE } from "@polaris/core";

export interface AddressPlaces {
    country(ip: string): string | null;
    asn(ip: string): number | null;
}

/** They change once a month. */
const CHECK_EVERY_MS = 60_000;

function openWhenAsked(path: string, clock: () => number): (ip: string) => unknown {
    let reader: Reader<Response> | null = null;
    let checkedAt = -Infinity;
    let seen = "";
    return (ip) => {
        const now = clock();
        if (now - checkedAt >= CHECK_EVERY_MS) {
            checkedAt = now;
            try {
                const { mtimeMs, size } = statSync(path);
                const stamp = `${mtimeMs}:${size}`;
                if (stamp !== seen) {
                    reader = new Reader<Response>(readFileSync(path));
                    seen = stamp;
                }
            } catch {
                // Not written yet, or not a database: the last good copy stays.
            }
        }
        try {
            return reader?.get(ip) ?? null;
        } catch {
            return null;
        }
    };
}

export function createPlaces(
    intelPath: string | undefined,
    clock: () => number = Date.now
): AddressPlaces | undefined {
    if (!intelPath) return undefined;
    const countries = openWhenAsked(join(dirname(intelPath), GEO_COUNTRY_FILE), clock);
    const networks = openWhenAsked(join(dirname(intelPath), GEO_ASN_FILE), clock);
    return {
        country(ip) {
            const code = (countries(ip) as { country?: { iso_code?: unknown } } | null)?.country?.iso_code;
            return typeof code === "string" && /^[A-Z]{2}$/.test(code) ? code : null;
        },
        asn(ip) {
            const found = networks(ip) as { autonomous_system_number?: unknown } | null;
            const number = found?.autonomous_system_number;
            return typeof number === "number" ? number : null;
        }
    };
}
