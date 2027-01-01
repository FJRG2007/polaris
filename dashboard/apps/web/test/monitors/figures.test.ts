/**
 * What a monitor decides without a network: when it speaks, when a heartbeat is
 * late, what a pasted address becomes, and the figures its screen draws.
 */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";
import { checkInput } from "../../src/lib/monitors/schemas";
import { uptimeWindows } from "../../src/lib/monitors/figures";
import {
    addressAllowed,
    alertStep,
    jsonMatches,
    parseHeaders
} from "../../src/lib/monitors/checks";
import { checkinOutcome } from "../../src/lib/monitors/checkins";
import {
    monitorPayload,
    monitorValues
} from "../../src/lib/monitors/form";

const now = new Date("2026-03-10T12:00:00Z");

describe("alerts", () => {
    const step = (ok: boolean, failStreak: number, alertedDownAt: Date | null, muted = false) =>
        alertStep({ ok, failStreak, alertedDownAt, failAfter: 2, muted, now });

    it("announces down once after enough failures, and up once", () => {
        expect(step(false, 0, null).notify).toBeNull();
        expect(step(false, 1, null)).toMatchObject({ notify: "down", alertedDownAt: now });
        expect(step(false, 2, now).notify).toBeNull();
        expect(step(true, 3, now)).toEqual({ failStreak: 0, alertedDownAt: null, notify: "up" });
        expect(step(true, 1, null).notify).toBeNull();
    });

    it("waits out a maintenance window", () => {
        expect(step(false, 4, null, true)).toMatchObject({ notify: null, alertedDownAt: null });
        expect(step(false, 5, null).notify).toBe("down");
    });
});

describe("a heartbeat", () => {
    const beat = (lastBeatAgo: number | null, armedAgo: number, beatDown = false) =>
        checkinOutcome(
            {
                cron: "",
                timeZone: "UTC",
                runStartedAt: null,
                lastBeatAt:
                    lastBeatAgo === null ? null : new Date(now.getTime() - lastBeatAgo * 1000),
                armedAt: new Date(now.getTime() - armedAgo * 1000),
                beatDown,
                intervalSec: 300,
                graceSec: 60
            },
            now
        );

    it("waits for the first beat, then is down when late or told so", () => {
        expect(beat(null, 100)).toBeNull();
        expect(beat(null, 400)?.error).toBe("noBeat");
        expect(beat(100, 1000)?.ok).toBe(true);
        expect(beat(400, 1000)?.error).toBe("noBeat");
        expect(beat(100, 1000, true)?.error).toBe("reportedDown");
        // A beat from before it was switched on again says nothing.
        expect(beat(900, 100)).toBeNull();
    });
});

describe("request values", () => {
    it("reads only the document's own properties", () => {
        expect(jsonMatches('{"a":[{"b":true}]}', "$.a[0].b", "true")).toBe(true);
        expect(jsonMatches('{"a":1}', "a.__proto__", "")).toBe(false);
        expect(jsonMatches("<html>", "a", "")).toBe(false);
    });

    it("refuses headers that would change what is dialed", () => {
        expect(parseHeaders("Authorization: Bearer x")).toEqual({ authorization: "Bearer x" });
        expect(parseHeaders("Host: inside")).toBeNull();
        expect(parseHeaders("no colon")).toBeNull();
    });

    it("refuses a mapped loopback address in either spelling", () => {
        expect(addressAllowed("::ffff:127.0.0.1")).toBe(false);
        expect(addressAllowed("::ffff:7f00:1")).toBe(false);
        expect(addressAllowed("::ffff:c0a8:114")).toBe(true);
    });
});

describe("pasting an address and saving", () => {
    it("is enough for a website monitor", () => {
        const values = { ...monitorValues(null, ""), target: "example.com/health" };
        const parsed = checkInput.parse(monitorPayload(null, values));
        expect(parsed).toMatchObject({
            kind: "http",
            target: "https://example.com/health",
            method: "GET",
            followRedirects: true,
            failAfter: 2,
            certWarnDays: 14,
            expectStatus: null
        });
    });

    it("refuses a half typed address without throwing", () => {
        for (const target of ["", "http://", "https://[", "not an address"]) {
            const values = { ...monitorValues(null, ""), target };
            expect(checkInput.safeParse(monitorPayload(null, values)).success).toBe(false);
        }
    });

    it("is enough for every other thing watched", () => {
        for (const kind of ["icmp", "tls", "dns", "push"] as const) {
            const values = { ...monitorValues(null, "", kind), target: "example.com" };
            expect(checkInput.safeParse(monitorPayload(null, values)).success).toBe(true);
        }
    });
});

describe("uptime windows", () => {
    it("takes the last day from single runs and longer ones from the days", () => {
        const day = (ago: number, up: number) => ({
            day: new Date(Date.UTC(2026, 2, 10 - ago)),
            total: 10,
            up,
            latencySum: 0
        });
        const samples = [
            { at: now, ok: true, latencyMs: 1 },
            { at: now, ok: false, latencyMs: null }
        ];
        expect(uptimeWindows(samples, [day(0, 10), day(20, 0)], now)).toEqual({
            "24h": 50,
            "7d": 100,
            "30d": 50,
            "90d": 50
        });
    });
});

describe("the monitor bells", () => {
    it("are declared notification kinds under Watch", () => {
        const ids = core.NOTIFICATION_EVENTS.map((one) => one.id as string);
        for (const id of ["watch.monitorDown", "watch.monitorUp", "watch.certExpiring"]) {
            expect(ids).toContain(id);
        }
    });
});
