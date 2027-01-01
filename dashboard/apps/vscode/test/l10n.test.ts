import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, string>;

function used(folder: string): string[] {
    return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory()) return used(path);
        const source = readFileSync(join(root, path), "utf8");
        return [...source.matchAll(/(?:l10n\.t|\bt)\(\s*("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1]!) as string);
    });
}

describe("texts", () => {
    it("are all said in Spanish, with the same placeholders", () => {
        const es = json("l10n/bundle.l10n.es.json");
        const keys = new Set(used("src"));
        expect([...keys].filter((key) => !es[key])).toEqual([]);
        expect(Object.keys(es).filter((key) => !keys.has(key))).toEqual([]);
        const holes = (text: string) => (text.match(/\{\d\}/g) ?? []).sort();
        for (const key of keys) expect(holes(es[key]!), key).toEqual(holes(key));
    });

    it("name every manifest text in both languages", () => {
        const manifest = readFileSync(join(root, "package.json"), "utf8");
        const named = [...manifest.matchAll(/"%([^%"]+)%"/g)].map((match) => match[1]!);
        for (const file of ["package.nls.json", "package.nls.es.json"])
            expect(named.filter((key) => !json(file)[key])).toEqual([]);
    });
});
