/**
 * One engine says where an address is. The country file, the lookup providers and
 * Dymo's locate call live in `lib/ip-location.ts` and nowhere else, so a rule that
 * reads a country and a screen that shows a city cannot disagree, and a fix to the
 * lookup is made once.
 */

import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../../src");
const ENGINE = join(SRC, "lib", "ip-location.ts");
/** Where Dymo's client is defined: the engine is the only caller of what it exports. */
const DYMO_CLIENT = join(SRC, "lib", "integrations", "dymo.ts");
/** Says what each outside name is for on the outbound screen; it calls none of them. */
const OUTBOUND_NAMES = join(SRC, "lib", "outbound", "known.ts");

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return sources(path);
        return /\.(?:ts|tsx)$/.test(name) ? [path] : [];
    });
}

const FORBIDDEN: readonly [string, RegExp][] = [
    ["reads the country database", /mmdb-lib|download\.db-ip\.com|dbip-country/],
    ["calls a lookup provider", /ip-api\.com|ipwho\.is|freeipapi\.com|ipapi\.co/],
    ["asks Dymo where an address is", /\blocateIp\b/],
    ["imports a module that no longer exists", /@\/lib\/(?:geo-service|analytics-geoip)\b/]
];

describe("the one IP location engine", () => {
    const files = sources(SRC).filter(
        (path) => ![ENGINE, DYMO_CLIENT, OUTBOUND_NAMES].includes(path)
    );

    for (const [what, pattern] of FORBIDDEN) {
        it(`nothing outside it ${what}`, () => {
            const offenders = files
                .filter((path) => pattern.test(readFileSync(path, "utf8")))
                .map((path) => relative(SRC, path));
            expect(offenders).toEqual([]);
        });
    }

    it("only names the providers where the outbound screen explains them", () => {
        expect(readFileSync(OUTBOUND_NAMES, "utf8")).not.toMatch(/\bfetch|https?:|\bimport\b/);
    });

    it("is the file that does", () => {
        const engine = readFileSync(ENGINE, "utf8");
        for (const [, pattern] of FORBIDDEN.slice(0, 3)) expect(pattern.test(engine)).toBe(true);
    });
});
