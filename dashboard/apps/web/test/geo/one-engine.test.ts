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
    const files = sources(SRC).filter((path) => path !== ENGINE && path !== DYMO_CLIENT);

    for (const [what, pattern] of FORBIDDEN) {
        it(`nothing outside it ${what}`, () => {
            const offenders = files
                .filter((path) => pattern.test(readFileSync(path, "utf8")))
                .map((path) => relative(SRC, path));
            expect(offenders).toEqual([]);
        });
    }

    it("is the file that does", () => {
        const engine = readFileSync(ENGINE, "utf8");
        for (const [, pattern] of FORBIDDEN.slice(0, 3)) expect(pattern.test(engine)).toBe(true);
    });
});
