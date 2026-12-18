import { describe, expect, it } from "vitest";
import * as rules from "@/lib/router/alerts/rules";

const R = "00000000-0000-4000-8000-000000000001";
const LINE = rules.lineKey(R, "wan1");
const MIN = 60_000;

/** Runs one key through a series of observations, a minute apart; answers every change. */
function run(series: readonly boolean[], start = 0) {
    let watches: rules.Watches = {};
    const changes: ({ at: number } & rules.Change)[] = [];
    series.forEach((up, index) => {
        const now = start + index * MIN;
        const result = rules.stepAll(watches, new Map([[LINE, up]]), now);
        watches = result.next;
        for (const change of result.changes) changes.push({ at: now, ...change });
    });
    return { watches, changes };
}

describe("debounce", () => {
    it("announces nothing on first sight", () => {
        expect(run([false]).changes).toEqual([]);
    });

    it("needs the state to hold for the whole hold", () => {
        const { changes } = run([true, false, false, true, true]);
        expect(changes).toEqual([]);
    });

    it("announces a drop once it has held, with no duration", () => {
        const { changes } = run([true, false, false, false, false, false]);
        expect(changes).toEqual([{ at: 3 * MIN, key: LINE, to: "down", downMs: null }]);
    });

    it("announces the recovery with how long it was down", () => {
        const { changes } = run([true, false, false, false, false, true, true, true]);
        expect(changes.map((one) => one.to)).toEqual(["down", "up"]);
        expect(changes[1]!.downMs).toBe(4 * MIN);
    });

    it("does not announce a recovery whose drop was never announced", () => {
        const { changes } = run([true, false, false, true, true, true]);
        expect(changes).toEqual([]);
    });
});

describe("flapping", () => {
    // Down for three passes, up for three, over and over.
    const flap = Array.from({ length: 4 }, () => [false, false, false, true, true, true]).flat();

    it("announces a repeated drop at most once in the cooldown", () => {
        const { changes } = run([true, ...flap]);
        const down = changes.filter((one) => one.to === "down");
        // Four cycles of six minutes: at most one announced drop per ten.
        expect(down.length).toBeGreaterThanOrEqual(1);
        expect(down.length).toBeLessThan(4);
    });

    it("pairs every announced recovery with an announced drop", () => {
        const { changes } = run([true, ...flap]);
        const up = changes.filter((one) => one.to === "up").length;
        const down = changes.filter((one) => one.to === "down").length;
        expect(up).toBeLessThanOrEqual(down);
    });

    it("announces a drop again after the cooldown", () => {
        const long = [true, false, false, false, true, true, true];
        const later = Array.from({ length: 12 }, () => true);
        const { changes } = run([...long, ...later, false, false, false]);
        expect(changes.filter((one) => one.to === "down")).toHaveLength(2);
    });
});

describe("what a pass did not see", () => {
    it("drops a key that is gone", () => {
        const before = rules.stepAll({}, new Map([[LINE, true]]), 0).next;
        expect(rules.stepAll(before, new Map(), MIN).next).toEqual({});
    });

    it("keeps what belongs to a router that did not answer", () => {
        const before = rules.stepAll({}, new Map([[LINE, true]]), 0).next;
        const next = rules.stepAll(before, new Map(), MIN, (key) =>
            rules.inScopes(key, new Set([R]))
        ).next;
        expect(next[LINE]).toEqual(before[LINE]);
    });

    it("never keeps a router's own key through the scope", () => {
        expect(rules.inScopes(rules.routerKey(R), new Set([R]))).toBe(false);
    });
});

describe("keys", () => {
    it("reads them back", () => {
        expect(rules.keyOf(LINE)).toEqual({ subject: "line", scope: R, name: "wan1" });
        expect(rules.keyOf(rules.accessPointKey("native", "aa:bb:cc:00:00:01"))).toEqual({
            subject: "accessPoint",
            scope: "native",
            name: "AA:BB:CC:00:00:01"
        });
        expect(rules.keyOf("nonsense")).toBeNull();
    });
});

describe("new devices", () => {
    const main = { id: "net-main", role: "trusted" };
    const guest = { id: "net-guest", role: "guest" };
    const all = () => true;
    const dev = (mac: string, networkId: string | null = main.id) => ({ mac, networkId });

    it("baselines the devices already there", () => {
        const first = rules.newDevices(rules.EMPTY_MEMORY, [dev("A1"), dev("A2")], all);
        expect(first.joined).toEqual([]);
        expect(first.memory.baselined).toBe(true);
        expect(first.memory.seen).toEqual(["A1", "A2"]);
    });

    it("confirms a device on the second pass it is seen", () => {
        const base = rules.newDevices(rules.EMPTY_MEMORY, [dev("A1")], all).memory;
        const one = rules.newDevices(base, [dev("A1"), dev("B1")], all);
        expect(one.joined).toEqual([]);
        const two = rules.newDevices(one.memory, [dev("A1"), dev("B1")], all);
        expect(two.joined).toEqual([dev("B1")]);
        const three = rules.newDevices(two.memory, [dev("A1"), dev("B1")], all);
        expect(three.joined).toEqual([]);
    });

    it("forgets a device that was only seen once", () => {
        const base = rules.newDevices(rules.EMPTY_MEMORY, [dev("A1")], all).memory;
        const one = rules.newDevices(base, [dev("B1")], all);
        const gone = rules.newDevices(one.memory, [], all);
        expect(gone.memory.pending).toEqual({});
        const back = rules.newDevices(gone.memory, [dev("B1")], all);
        expect(back.joined).toEqual([]);
    });

    it("remembers but does not announce a device on a network that is off", () => {
        const announces = (id: string | null) => id !== guest.id;
        const base = rules.newDevices(rules.EMPTY_MEMORY, [], announces).memory;
        let memory = base;
        let joined: rules.Present[] = [];
        for (let pass = 0; pass < 2; pass++) {
            const step = rules.newDevices(memory, [dev("G1", guest.id)], announces);
            memory = step.memory;
            joined = [...joined, ...step.joined];
        }
        expect(joined).toEqual([]);
        expect(memory.seen).toContain("G1");
    });

    it("bounds what it remembers", () => {
        const many = Array.from({ length: rules.MAX_SEEN_DEVICES + 50 }, (_, index) =>
            dev(`M${index}`)
        );
        expect(rules.newDevices(rules.EMPTY_MEMORY, many, all).memory.seen).toHaveLength(
            rules.MAX_SEEN_DEVICES
        );
    });

    it("reads a broken memory as empty", () => {
        expect(rules.parseMemory("{not json")).toEqual(rules.EMPTY_MEMORY);
        expect(rules.parseMemory(JSON.stringify({ baselined: "yes" }))).toEqual(rules.EMPTY_MEMORY);
        expect(rules.parseMemory(null)).toEqual(rules.EMPTY_MEMORY);
    });
});

describe("per-network choice", () => {
    it("follows the role until somebody chooses", () => {
        expect(rules.announcesJoins({}, { id: "a", role: "trusted" })).toBe(true);
        expect(rules.announcesJoins({}, { id: "b", role: "guest" })).toBe(false);
        expect(rules.announcesJoins({}, { id: "c", role: "iot" })).toBe(false);
    });

    it("lets a choice override the role either way", () => {
        expect(rules.announcesJoins({ b: true }, { id: "b", role: "guest" })).toBe(true);
        expect(rules.announcesJoins({ a: false }, { id: "a", role: "trusted" })).toBe(false);
    });

    it("reads a broken choice store as no choices", () => {
        expect(rules.parseChoices("[1]")).toEqual({});
        expect(rules.parseChoices("{\"a\":true}")).toEqual({ a: true });
    });
});

describe("grouping", () => {
    const name = (key: string) => key.split(":").pop()!;
    const down = (key: string): rules.Change => ({ key, to: "down", downMs: null });

    it("makes one notice per router and direction however many lines changed", () => {
        const notices = rules.groupChanges(
            [down(rules.lineKey(R, "wan1")), down(rules.lineKey(R, "wan2"))],
            name
        );
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({
            event: "network.routerLineDown",
            routerId: R,
            names: ["wan1", "wan2"],
            count: 2
        });
    });

    it("keeps lines and access points apart, and drops from recoveries", () => {
        const notices = rules.groupChanges(
            [
                down(rules.lineKey(R, "wan1")),
                { key: rules.lineKey(R, "wan2"), to: "up", downMs: 2 * MIN },
                { key: rules.accessPointKey(R, "aa:bb:cc:00:00:02"), to: "down", downMs: null }
            ],
            name
        );
        expect(notices.map((one) => one.event).sort()).toEqual([
            "network.routerApOffline",
            "network.routerLineDown",
            "network.routerLineUp"
        ]);
    });

    it("takes the longest outage of a group of recoveries", () => {
        const [notice] = rules.groupChanges(
            [
                { key: rules.lineKey(R, "wan1"), to: "up", downMs: 2 * MIN },
                { key: rules.lineKey(R, "wan2"), to: "up", downMs: 9 * MIN }
            ],
            name
        );
        expect(notice!.downMs).toBe(9 * MIN);
    });

    it("names a few and counts the rest", () => {
        const changes = Array.from({ length: 9 }, (_, index) =>
            down(rules.accessPointKey("native", `aa:bb:cc:00:00:${index}`))
        );
        const [notice] = rules.groupChanges(changes, name);
        expect(notice!.names).toHaveLength(rules.MAX_NAMES);
        expect(notice!.count).toBe(9);
    });

    it("makes one notice per network for new devices", () => {
        const notices = rules.groupJoined(
            R,
            [
                { mac: "A1", networkId: "net-main" },
                { mac: "A2", networkId: "net-main" },
                { mac: "A3", networkId: "net-guest" }
            ],
            (id) => (id === "net-main" ? "Main" : "Devices")
        );
        expect(notices.map((one) => [one.networkName, one.count])).toEqual([
            ["Main", 2],
            ["Devices", 1]
        ]);
    });

    it("ignores a router's own key", () => {
        expect(rules.groupChanges([down(rules.routerKey(R))], name)).toEqual([]);
    });
});

describe("span", () => {
    it("picks the unit that reads best", () => {
        expect(rules.span(0)).toEqual({ value: 1, unit: "seconds" });
        expect(rules.span(90_000)).toEqual({ value: 90, unit: "seconds" });
        expect(rules.span(5 * MIN)).toEqual({ value: 5, unit: "minutes" });
        expect(rules.span(3 * 3_600_000)).toEqual({ value: 3, unit: "hours" });
    });
});
