/**
 * Location data reaching the edge: only when a rule asks, only when it changed, to every
 * server with a guard, and one that is asleep never holds up the rest.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

const dir = mkdtempSync(join(tmpdir(), "polaris-places-"));
const edge = join(dir, "edge");
let asks: string[] = [];
let hosts: { id: string; ownerId: string }[] = [];
const asleep = new Set<string>();
const pushed: string[] = [];
const settings = new Map<string, string>();

vi.mock("@polaris/db", () => ({
    prisma: {
        wafRule: {
            count: async ({ where }: { where: { OR: { rules?: { contains: string } }[] } }) =>
                asks.some((kind) => where.OR[0]!.rules!.contains === `"field":"${kind}"`) ? 1 : 0
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/ip-location", () => ({
    locationFile: async (kind: string) => {
        const path = join(dir, `${kind}.db`);
        if (!existsSync(path)) return null;
        const { size, mtimeMs } = statSync(path);
        return { path, size, mtimeMs };
    }
}));
vi.mock("@/lib/waf-intel-service", () => ({
    snapshotPath: () => join(edge, "waf-intel.json"),
    serversWithGuards: async () => hosts,
    edgeOf: async (host: { id: string }) => {
        if (asleep.has(host.id)) throw new Error("no answer");
        return {
            pushPlaces: async (file: string, packed: Buffer) =>
                void pushed.push(`${host.id} ${file} ${gunzipSync(packed).toString()}`)
        };
    }
}));

const { publishWafPlaces } = await import("@/lib/waf-places");
const country = join(edge, "geo-country.mmdb");

beforeEach(() => {
    rmSync(edge, { recursive: true, force: true });
    writeFileSync(join(dir, "country.db"), "one");
    asks = ["country"];
    hosts = [];
    asleep.clear();
    pushed.length = 0;
    settings.clear();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("handing out location data", () => {
    it("does nothing while no rule asks", async () => {
        asks = [];
        await publishWafPlaces();
        expect(existsSync(edge)).toBe(false);
    });

    it("writes only the file a rule reads, and again only when it changed", async () => {
        await publishWafPlaces();
        expect(readFileSync(country, "utf8")).toBe("one");
        expect(existsSync(join(edge, "geo-asn.mmdb"))).toBe(false);
        const first = statSync(country).ctimeMs;
        await publishWafPlaces();
        expect(statSync(country).ctimeMs).toBe(first);
        writeFileSync(join(dir, "country.db"), "newer");
        await publishWafPlaces();
        expect(readFileSync(country, "utf8")).toBe("newer");
    });

    it("reaches every server once, and tries a sleeping one again", async () => {
        hosts = [
            { id: "a", ownerId: "o" },
            { id: "b", ownerId: "o" }
        ];
        asleep.add("a");
        await publishWafPlaces();
        expect(pushed).toEqual(["b geo-country.mmdb one"]);
        asleep.clear();
        await publishWafPlaces();
        expect(pushed).toEqual(["b geo-country.mmdb one", "a geo-country.mmdb one"]);
        await publishWafPlaces();
        expect(pushed).toHaveLength(2);
    });
});
