/**
 * Monitors as code: what is written out reads back the same, credentials stay
 * out, and a document that could blow up is not read.
 */

import { describe, expect, it } from "vitest";
import { fromYaml, keepSecrets, MAX_MONITORS, toYaml } from "@/lib/monitors/code";

const http = {
    kind: "http",
    name: "API",
    target: "https://example.com/health",
    headers: "Authorization: Bearer abc\nAccept: application/json",
    method: "GET",
    intervalSec: 60,
    timeoutMs: 10000,
    enabled: true,
    failAfter: 2,
    certWarnDays: null,
    keyword: "",
    tags: ["prod"]
};

describe("monitors as code", () => {
    it("round-trips without the credentials", () => {
        const yaml = toYaml([http]);
        expect(yaml).not.toContain("Bearer");
        const read = fromYaml(yaml)!;
        expect(read.refused).toEqual([]);
        expect(read.monitors[0]).toMatchObject({
            kind: "http",
            name: "API",
            headers: "Accept: application/json",
            tags: ["prod"]
        });
    });

    it("keeps a stored credential the document could not carry", () => {
        expect(keepSecrets("Accept: text/plain", "Cookie: a=1\nAccept: x")).toBe(
            "Accept: text/plain\nCookie: a=1"
        );
    });

    it("names the entries it cannot read", () => {
        const read = fromYaml("version: 1\nmonitors:\n  - kind: tcp\n    target: db.example.com\n")!;
        expect(read.monitors).toEqual([]);
        expect(read.refused).toEqual(["1: port"]);
    });

    it("refuses what is not a document, aliases and too many entries", () => {
        expect(fromYaml("just words")).toBeNull();
        expect(fromYaml("a: &a [x]\nmonitors: [*a]")).toBeNull();
        expect(fromYaml(`monitors: [${"1,".repeat(MAX_MONITORS + 1)}]`)).toBeNull();
    });
});
