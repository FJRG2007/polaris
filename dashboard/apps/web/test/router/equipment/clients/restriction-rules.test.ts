/**
 * The raw rules a restriction is, and how the router's own replies are read back
 * into it: order (blocks, exceptions, drops), windows that cross midnight, and the
 * `time` value RouterOS prints in its own order.
 */

import { describe, expect, it } from "vitest";
import * as reconcile from "@/lib/router/equipment/reconcile";
import * as rules from "@/lib/router/equipment/clients/rules";

const MAC = "AA:11:22:33:44:01";
const OTHER = "AA:11:22:33:44:02";
const none: reconcile.CurrentState = new Map();
const ALL_DAYS = [...rules.DAYS];
const everything = { scope: "everything" as const, destinations: [], schedule: null };

describe("windowsOf", () => {
    it("is one rule inside a day, with the days named only when not all seven", () => {
        expect(rules.windowsOf({ days: ALL_DAYS, from: "09:00", to: "17:00" })).toEqual([
            { part: "a", time: "09:00:00-17:00:00" }
        ]);
        expect(rules.windowsOf({ days: ["sat", "sun"], from: "09:00", to: "17:00" })).toEqual([
            { part: "a", time: "09:00:00-17:00:00,sat,sun" }
        ]);
    });

    it("is two past midnight, the morning on the days after", () => {
        expect(rules.windowsOf({ days: ["fri", "sun"], from: "22:00", to: "07:00" })).toEqual([
            { part: "a", time: "22:00:00-23:59:59,fri,sun" },
            { part: "b", time: "00:00:00-07:00:00,mon,sat" }
        ]);
        // Sunday night runs into Monday morning: the week wraps.
        expect(rules.windowsOf({ days: ["sun"], from: "23:00", to: "01:00" })[1]!.time).toBe(
            "00:00:00-01:00:00,mon"
        );
        // Ending at midnight needs no morning.
        expect(rules.windowsOf({ days: ALL_DAYS, from: "20:00", to: "00:00" })).toHaveLength(1);
    });
});

describe("desiredRules with a restriction", () => {
    it("puts blocks, then exceptions, then drops, whatever order they were asked in", () => {
        const desired = rules.desiredRules(none, [
            {
                kind: "restrict",
                mac: MAC,
                restriction: { scope: "internet", destinations: [], schedule: null }
            },
            { kind: "block", mac: OTHER, on: true }
        ]);
        expect(desired.owned.map((one) => one.key.split(":")[1])).toEqual([
            "block",
            "allow",
            "allow",
            "allow",
            "deny"
        ]);
    });

    it("replaces the device's own rules and leaves everyone else's", () => {
        const first = rules.desiredRules(none, [
            { kind: "restrict", mac: MAC, restriction: everything },
            { kind: "restrict", mac: OTHER, restriction: everything }
        ]);
        const current: reconcile.CurrentState = new Map([
            [
                rules.RAW,
                first.owned.map((one, index) => ({
                    ".id": `*${index}`,
                    ...one.fields,
                    comment: `polaris:${one.key}`
                }))
            ],
            [rules.QUEUE, []]
        ]);
        const next = rules.desiredRules(current, { kind: "restrict", mac: MAC, restriction: null });
        expect(next.owned.map((one) => one.key)).toEqual([`client:deny:${OTHER}:everything:a:0`]);
    });
});

describe("readRules", () => {
    const row = (key: string, fields: Record<string, string>) => ({
        ".id": "*1",
        chain: "prerouting",
        comment: `polaris:${key}`,
        ...fields
    });

    it("reads a restriction and its destinations back", () => {
        const read = rules.readRules(
            [
                row(`client:deny:${MAC}:destinations:a:0`, {
                    "dst-address": "203.0.113.7",
                    "src-mac-address": MAC,
                    action: "drop"
                }),
                row(`client:deny:${MAC}:destinations:a:1`, {
                    "dst-address": "198.51.100.0/24",
                    "src-mac-address": MAC,
                    action: "drop"
                })
            ],
            []
        );
        expect(read.restrictions.get(MAC)).toEqual({
            scope: "destinations",
            destinations: ["203.0.113.7", "198.51.100.0/24"],
            schedule: null
        });
    });

    it("joins the evening and the morning into the schedule that was asked", () => {
        const read = rules.readRules(
            [
                row(`client:deny:${MAC}:internet:a:0`, { time: "22:00:00-23:59:59,sun,fri" }),
                row(`client:deny:${MAC}:internet:b:0`, { time: "00:00:00-07:00:00,mon,sat" })
            ],
            []
        );
        // RouterOS printed the days its own way; the week's order is what is kept.
        expect(read.restrictions.get(MAC)!.schedule).toEqual({
            days: ["fri", "sun"],
            from: "22:00",
            to: "07:00"
        });
    });

    it("does not read a block as a restriction, nor a disabled rule as anything", () => {
        const read = rules.readRules(
            [
                row(`client:block:${MAC}`, { action: "drop" }),
                row(`client:deny:${OTHER}:everything:a:0`, { disabled: "true" })
            ],
            []
        );
        expect(read.blocked.has(MAC)).toBe(true);
        expect(read.restrictions.size).toBe(0);
    });
});

describe("normalizeTime", () => {
    it("compares the same rule the same, however RouterOS orders or elides the days", () => {
        expect(reconcile.normalizeTime("22:00:00-23:59:59,fri,mon")).toBe(
            reconcile.normalizeTime("22:00-23:59:59,mon,fri")
        );
        expect(reconcile.normalizeTime("09:00:00-17:00:00,sun,mon,tue,wed,thu,fri,sat")).toBe(
            "09:00:00-17:00:00"
        );
        expect(reconcile.normalizeTime(undefined)).toBe("");
    });

    it("leaves an unchanged restriction unchanged on the router", () => {
        const desired = rules.desiredRules(none, {
            kind: "restrict",
            mac: MAC,
            restriction: {
                scope: "everything",
                destinations: [],
                schedule: { days: ["mon", "fri"], from: "09:00", to: "17:00" }
            }
        });
        const printed = desired.owned.map((one, index) => ({
            ".id": `*${index}`,
            ...one.fields,
            // As the router prints it: days in its own order.
            time: "09:00:00-17:00:00,fri,mon",
            comment: `polaris:${one.key}`
        }));
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, printed],
            [rules.QUEUE, []]
        ]);
        expect(reconcile.diff(desired, current)).toEqual([]);
    });
});
