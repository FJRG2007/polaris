import { describe, expect, it } from "vitest";
import * as rules from "@/lib/router/starlink/rules";

const MINUTE = 60_000;

const outage = (startedAt: number, durationMs: number, cause: string): rules.DishEvent => ({
    kind: "outage",
    cause,
    startedAt,
    durationMs
});

describe("the dish's cause beside a line outage", () => {
    it("takes the event that shares most of the outage, with its exact length", () => {
        const events = [
            outage(10 * MINUTE, 2_000, "noPings"),
            outage(11 * MINUTE, 200_000, "obstructed")
        ];
        expect(rules.labelLineOutage(10 * MINUTE, 15 * MINUTE, events, 0)).toEqual({
            kind: "outage",
            cause: "obstructed",
            seconds: 200
        });
    });

    it("says nothing when no dish event is near", () => {
        const events = [outage(60 * MINUTE, 5_000, "noSats")];
        expect(rules.labelLineOutage(10 * MINUTE, 15 * MINUTE, events, 0)).toBeNull();
    });

    it("labels only the lines through the dish", () => {
        const fiber = { port: "ether1", name: "Fiber", address: "203.0.113.4/24" };
        const named = { port: "ether2", name: "Starlink", address: null };
        const natted = { port: "ether3", name: "Backup", address: "100.64.1.2/10" };
        expect([...rules.starlinkPorts([fiber, named, natted])]).toEqual(["ether2"]);
        expect([...rules.starlinkPorts([fiber, natted])]).toEqual(["ether3"]);
    });

    it("looks at once after an update that could not go around a covering network", () => {
        const old = JSON.stringify({ everSeen: false, misses: 28, nextAt: 9e12 });
        expect(rules.parseState(old).nextAt).toBe(0);
        const kept = JSON.stringify({ shadowed: false, nextAt: 9e12 });
        expect(rules.parseState(kept).nextAt).toBe(9e12);
    });
});
