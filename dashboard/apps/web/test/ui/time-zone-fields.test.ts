/**
 * A time zone is chosen from the zone picker, never typed.
 *
 * It used to be a plain text box ("Europe/Madrid") with a hint explaining the
 * format, in a dozen forms. This walks every screen's source for a text input
 * that asks for a time zone, and the catalogs for a hint or placeholder that
 * explains the IANA format, so one coming back fails here.
 */

import { describe, expect, it } from "vitest";
import { join, relative, sep } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = join(__dirname, "..", "..", "..", "..");
const ROOTS = ["apps", "packages/ui/src"].map((path) => join(DASHBOARD, path));
const SKIP = new Set(["node_modules", ".next", "dist", "test", "tests"]);

function walk(dir: string, found: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, found);
        else found.push(path);
    }
    return found;
}

const files = ROOTS.flatMap((root) => walk(root));
const shown = (path: string) => relative(DASHBOARD, path).split(sep).join("/");

describe("time zone fields", () => {
    it("has no text input that asks for a time zone", () => {
        const offenders: string[] = [];
        for (const path of files.filter((one) => one.endsWith(".tsx"))) {
            const source = readFileSync(path, "utf8");
            for (const tag of source.match(/<(?:ui\.)?Input\b[\s\S]*?\/>/g) ?? []) {
                const zoneValue = /(value|aria-label)=\{[^}]*(time ?zone|timezone)/i.test(tag);
                const zonePlaceholder =
                    /placeholder=(?:"(?:Europe|America|Asia|UTC)\b|\{[^}]*time ?zone)/i.test(tag);
                if (zoneValue || zonePlaceholder) offenders.push(shown(path));
            }
        }
        expect(offenders).toEqual([]);
    });

    it("has no hint or placeholder that explains the IANA format", () => {
        const offenders: string[] = [];
        const catalogs = files.filter((one) => /messages[\\/](en-US|es-ES)[\\/].*\.json$/.test(one));
        for (const path of catalogs) {
            for (const line of readFileSync(path, "utf8").split("\n")) {
                const key = /^\s*"([^"]+)":/.exec(line)?.[1] ?? "";
                if (/(hint|placeholder)$/i.test(key) && /\b(Europe|America|Asia)\/[A-Z]/.test(line))
                    offenders.push(`${shown(path)}: ${key}`);
            }
        }
        expect(offenders).toEqual([]);
    });
});
