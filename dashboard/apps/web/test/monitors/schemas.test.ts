/** A monitor as typed: what is normalized, and what is refused. */

import { describe, expect, it } from "vitest";
import { checkInput } from "../../src/lib/monitors/schemas";

const componentId = "0190f1a0-0000-7000-8000-000000000001";

describe("checkInput", () => {
    it("answers an empty or half-typed address with an issue, never a throw", () => {
        // The Add check dialog validates as soon as it opens, with no address yet.
        const base = { componentId, kind: "http" };
        for (const target of ["", "https", "not a url"]) {
            expect(() => checkInput.safeParse({ ...base, target })).not.toThrow();
            expect(checkInput.safeParse({ ...base, target }).success).toBe(false);
        }
    });

    it("takes an HTTP check and defaults its timing", () => {
        const parsed = checkInput.parse({
            componentId,
            kind: "http",
            target: " https://example.com/health "
        });
        expect(parsed).toMatchObject({
            kind: "http",
            target: "https://example.com/health",
            intervalSec: 60,
            timeoutMs: 10_000,
            expectStatus: null
        });
    });

    it("refuses other schemes, credentials in the URL, and intervals under thirty seconds", () => {
        expect(
            checkInput.safeParse({ componentId, kind: "http", target: "ftp://example.com" }).success
        ).toBe(false);
        expect(
            checkInput.safeParse({ componentId, kind: "http", target: "https://a:b@example.com" })
                .success
        ).toBe(false);
        expect(
            checkInput.safeParse({
                componentId,
                kind: "http",
                target: "https://example.com",
                intervalSec: 10
            }).success
        ).toBe(false);
        expect(
            checkInput.safeParse({
                componentId,
                kind: "http",
                target: "https://example.com",
                timeoutMs: 60_000
            }).success
        ).toBe(false);
    });

    it("needs a port for TCP and defaults one for latency", () => {
        expect(checkInput.safeParse({ componentId, kind: "tcp", target: "db.lan" }).success).toBe(
            false
        );
        expect(
            checkInput.parse({ componentId, kind: "tcp", target: " DB.lan ", port: "5432" })
        ).toMatchObject({
            target: "db.lan",
            port: 5432
        });
        expect(
            checkInput.parse({ componentId, kind: "ping", target: "example.com" })
        ).toMatchObject({ port: 443 });
    });

    it("needs a known record type for DNS and refuses a host with a path", () => {
        expect(
            checkInput.safeParse({
                componentId,
                kind: "dns",
                target: "example.com",
                dnsType: "SRV"
            }).success
        ).toBe(false);
        expect(
            checkInput.safeParse({
                componentId,
                kind: "dns",
                target: "example.com/x",
                dnsType: "A"
            }).success
        ).toBe(false);
        expect(
            checkInput.safeParse({ componentId, kind: "dns", target: "example.com", dnsType: "A" })
                .success
        ).toBe(true);
    });

    it("refuses an unknown kind", () => {
        expect(
            checkInput.safeParse({ componentId, kind: "smtp", target: "example.com" }).success
        ).toBe(false);
    });
});

describe("a monitor's name, tags and window", () => {
    const base = { kind: "http", target: "https://example.com" };

    it("normalizes tags and drops repeats", () => {
        const parsed = checkInput.parse({ ...base, tags: [" Prod  EU ", "prod eu"] });
        expect(parsed.tags).toEqual(["prod eu"]);
    });

    it("takes a maintenance window only with both ends in order", () => {
        const at = (hour: number) => `2026-03-10T${hour}:00:00Z`;
        const window = (from: string | null, to: string | null) =>
            checkInput.safeParse({
                ...base,
                maintenanceStartsAt: from,
                maintenanceEndsAt: to
            }).success;
        expect(window(at(10), at(11))).toBe(true);
        expect(window(at(11), at(10))).toBe(false);
        expect(window(at(10), null)).toBe(false);
        expect(window(null, null)).toBe(true);
    });
});
