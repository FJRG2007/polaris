import { describe, expect, it } from "vitest";
import * as rules from "@/lib/router/starlink/rules";
import type { DishStatus } from "@/lib/router/starlink/decode";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);

const status = (obstructedFraction: number | null): DishStatus => ({
    state: "connected",
    uptimeS: 1000,
    softwareVersion: null,
    hardwareVersion: null,
    alerts: [],
    obstructedFraction,
    currentlyObstructed: false,
    pingLatencyMs: 30,
    pingDropRate: 0,
    downlinkBps: null,
    uplinkBps: null,
    ethernetMbps: null
});
const snapshot = (fraction: number | null = 0): rules.Snapshot => ({
    at: T0,
    status: status(fraction),
    pingDropRate: null,
    pingLatencyMs: null
});

describe("looking for a dish that is not there", () => {
    it("backs off from two minutes up to the cap, and never asks before it is due", () => {
        let state = rules.EMPTY_STATE;
        const gaps: number[] = [];
        for (let i = 0; i < 12; i += 1) {
            state = rules.afterMiss(state, T0);
            gaps.push(state.nextAt - T0);
        }
        expect(gaps.slice(0, 4)).toEqual([2 * MIN, 4 * MIN, 8 * MIN, 16 * MIN]);
        expect(gaps.at(-1)).toBe(6 * 60 * MIN);
        expect(rules.isDue(state, T0 + 60 * MIN)).toBe(false);
        expect(rules.isDue(state, state.nextAt)).toBe(true);
    });

    it("looks for a dish that was there at least every ten minutes", () => {
        expect(rules.retryDelay(10, true)).toBe(10 * MIN);
        expect(rules.retryDelay(10, false)).toBe(6 * 60 * MIN);
    });

    it("never says anything about a dish that was never seen", () => {
        let state = rules.EMPTY_STATE;
        for (let i = 0; i < 6; i += 1) {
            state = rules.afterMiss(state, T0);
            const decided = rules.decideNotices(state, { answered: false }, T0);
            expect(decided.notices).toEqual([]);
            state = decided.state;
        }
    });

    it("an answer resets the misses and remembers when it was first seen", () => {
        const missed = rules.afterMiss(rules.afterMiss(rules.EMPTY_STATE, T0), T0);
        const seen = rules.afterAnswer(missed, snapshot(), T0 + MIN);
        expect(seen).toMatchObject({ misses: 0, everSeen: true, firstSeenAt: T0 + MIN });
        expect(seen.nextAt).toBe(T0 + MIN + rules.POLL_MS);
        expect(rules.afterAnswer(seen, snapshot(), T0 + 9 * MIN).firstSeenAt).toBe(T0 + MIN);
    });

    it("survives a damaged stored state", () => {
        expect(rules.parseState("{nope")).toEqual(rules.EMPTY_STATE);
        expect(rules.parseState(null)).toEqual(rules.EMPTY_STATE);
    });
});

describe("alerts", () => {
    it("calls a dish that was there offline once, after three misses", () => {
        let state = rules.afterAnswer(rules.EMPTY_STATE, snapshot(), T0);
        const said: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            state = rules.afterMiss(state, T0 + i * MIN);
            const decided = rules.decideNotices(state, { answered: false }, T0);
            said.push(...decided.notices.map((notice) => notice.event));
            state = decided.state;
        }
        expect(said).toEqual(["offline"]);
        // Back, then gone again: it is a new episode.
        state = rules.decideNotices(state, { answered: true, status: status(0) }, T0).state;
        expect(state.offlineAlerted).toBe(false);
    });

    it("says obstruction once after it holds, and again only after it cleared", () => {
        let state = rules.afterAnswer(rules.EMPTY_STATE, snapshot(), T0);
        const look = (fraction: number) =>
            rules.decideNotices(state, { answered: true, status: status(fraction) }, T0);
        const events: string[] = [];
        const run = (fraction: number, times: number) => {
            for (let i = 0; i < times; i += 1) {
                const decided = look(fraction);
                state = decided.state;
                events.push(...decided.notices.map((notice) => notice.event));
            }
        };
        run(0.08, rules.OBSTRUCTION_POLLS - 1);
        expect(events).toEqual([]);
        run(0.08, 3);
        expect(events).toEqual(["obstruction"]);
        // Between the two thresholds it neither clears nor re-alerts.
        run(0.04, 3);
        run(0.08, 8);
        expect(events).toEqual(["obstruction"]);
        run(0.01, 1);
        run(0.08, rules.OBSTRUCTION_POLLS);
        expect(events).toEqual(["obstruction", "obstruction"]);
    });

    it("a blip of obstruction does not alert", () => {
        let state = rules.afterAnswer(rules.EMPTY_STATE, snapshot(), T0);
        for (const fraction of [0.1, 0.1, 0.01, 0.1, 0.1, 0.01]) {
            const decided = rules.decideNotices(state, { answered: true, status: status(fraction) }, T0);
            expect(decided.notices).toEqual([]);
            state = decided.state;
        }
    });

    it("announces a long, recent outage once, and not a short or old one", () => {
        const state = rules.afterAnswer(rules.EMPTY_STATE, snapshot(), T0);
        const outages: rules.OutageNews[] = [
            { key: "a", cause: "obstructed", startedAt: T0 - 5 * MIN, durationMs: 90_000 },
            { key: "b", cause: "noSats", startedAt: T0 - 5 * MIN, durationMs: 20_000 },
            { key: "c", cause: "noSats", startedAt: T0 - 5 * 60 * MIN, durationMs: 900_000 }
        ];
        const first = rules.decideNotices(state, { answered: true, status: status(0), outages }, T0);
        expect(first.notices).toEqual([
            { event: "outage", cause: "obstructed", seconds: 90, key: "a" }
        ]);
        const again = rules.decideNotices(first.state, { answered: true, status: status(0), outages }, T0);
        expect(again.notices).toEqual([]);
    });
});

describe("labelling a public address change", () => {
    const outage = (startedAt: number, durationMs: number, cause = "noSats"): rules.DishEvent => ({
        kind: "outage",
        cause,
        startedAt,
        durationMs
    });
    const watched = T0 - 24 * 60 * MIN;

    it("names the outage the change came right after", () => {
        const events = [outage(T0 - 30 * MIN, 5 * MIN), outage(T0 - 300 * MIN, MIN, "obstructed")];
        expect(rules.labelIpChange(T0 - 22 * MIN, events, watched)).toEqual({
            kind: "outage",
            cause: "noSats",
            seconds: 300
        });
    });

    it("takes the closest event when several are near", () => {
        const events = [outage(T0 - 12 * MIN, 30_000, "obstructed"), outage(T0 - 1 * MIN, 40_000, "noSats")];
        expect(rules.labelIpChange(T0, events, watched)).toMatchObject({ cause: "noSats" });
    });

    it("names a restart", () => {
        const events: rules.DishEvent[] = [
            { kind: "reboot", cause: null, startedAt: T0 - 3 * MIN, durationMs: 0 }
        ];
        expect(rules.labelIpChange(T0, events, watched)).toEqual({ kind: "reboot" });
    });

    it("says there was no event when the dish was watched and nothing happened", () => {
        expect(rules.labelIpChange(T0, [outage(T0 - 120 * MIN, MIN)], watched)).toEqual({
            kind: "none"
        });
    });

    it("says nothing about a change from before the dish was watched", () => {
        expect(rules.labelIpChange(watched - MIN, [], watched)).toBeNull();
        expect(rules.labelIpChange(T0, [], null)).toBeNull();
    });
});
