/**
 * The queues a RouterOS router is given: the smart queue per line, the queues an
 * administrator writes, how they stand beside the Clients screen's caps, and how
 * the router's replies read back. Neutral fixtures only.
 */

import { describe, expect, it } from "vitest";
import * as queues from "@/lib/router/equipment/queues";
import * as reconcile from "@/lib/router/equipment/reconcile";
import * as rules from "@/lib/router/equipment/clients/rules";

const ROUTER = "00000000-0000-4000-8000-000000000001";
const none: reconcile.CurrentState = new Map();
const line: queues.SmartLine = { interface: "ether1", kind: "cake", down: 500, up: 40 };
const draft: queues.CustomQueue & { id: string } = {
    routerId: ROUTER,
    id: "abc123def0",
    name: "Guests",
    targets: ["10.20.30.0/24"],
    down: 20,
    up: 5,
    guaranteedDown: null,
    guaranteedUp: null,
    burst: null,
    schedule: null,
    disabled: false
};

/** What the router prints back for the records a desired state would add. */
function asCurrent(desired: reconcile.DesiredState): reconcile.CurrentState {
    const menus = new Map<string, Record<string, string>[]>();
    desired.owned.forEach((one, index) => {
        const list = menus.get(one.menu) ?? [];
        list.push({
            ".id": `*${(index + 1).toString(16).toUpperCase()}`,
            ...one.fields,
            comment: `polaris:${one.key}`
        });
        menus.set(one.menu, list);
    });
    return menus;
}

describe("smart queue", () => {
    it("is a queue type per kind and one queue per line, download first on the interface", () => {
        const records = queues.smartRecords([
            line,
            { ...line, interface: "ether2", kind: "fq_codel" }
        ]);
        expect(records.filter((one) => one.menu === queues.TYPE).map((one) => one.fields)).toEqual([
            { name: "polaris-cake", kind: "cake" },
            { name: "polaris-fq-codel", kind: "fq-codel" }
        ]);
        const first = records.find((one) => one.key === "queue:smart:ether1");
        expect(first?.fields).toEqual({
            name: "polaris-sqm-ether1",
            target: "ether1",
            "max-limit": "500M/40M",
            queue: "polaris-cake/polaris-cake"
        });
    });

    it("reads back as download then upload, whichever way the router counts", () => {
        const state = queues.desiredQueues(none, { kind: "smart", lines: [line] });
        const [row] = queues.readQueues(asCurrent(state).get(queues.SIMPLE)!);
        expect(row).toMatchObject({
            kind: "smart",
            id: "ether1",
            maxDown: 500e6,
            maxUp: 40e6,
            smart: "cake"
        });
    });

    it("refuses a second smart queue on one line and nonsense rates", () => {
        expect(
            queues.smartInputSchema.safeParse({ routerId: ROUTER, lines: [line, line] }).success
        ).toBe(false);
        expect(queues.smartLineSchema.safeParse({ ...line, down: 0 }).success).toBe(false);
        expect(queues.smartLineSchema.safeParse({ ...line, interface: "eth 1;" }).success).toBe(
            false
        );
        expect(queues.smartLineSchema.safeParse({ ...line, up: 1.5 }).success).toBe(false);
    });

    it("turning a line off removes only its queue and keeps the type", () => {
        const on = asCurrent(queues.desiredQueues(none, { kind: "smart", lines: [line] }));
        const off = queues.desiredQueues(on, { kind: "smart", lines: [] });
        const ops = reconcile.diff(off, on);
        expect(ops.map((op) => op.kind)).toEqual(["remove"]);
        expect(ops[0]).toMatchObject({ menu: queues.SIMPLE });
    });
});

describe("custom queues", () => {
    it("writes every field, so an edit can clear a burst or a schedule", () => {
        const record = queues.customRecord({
            ...draft,
            guaranteedDown: 10,
            guaranteedUp: 2,
            burst: { down: 40, up: 10, seconds: 20 },
            schedule: { days: ["mon", "tue"], from: "08:00", to: "18:00" }
        });
        expect(record.fields).toMatchObject({
            name: "Guests",
            target: "10.20.30.0/24",
            "max-limit": "5M/20M",
            "limit-at": "2M/10M",
            "burst-limit": "10M/40M",
            "burst-threshold": "4000k/16000k",
            "burst-time": "20s/20s",
            time: "08:00:00-18:00:00,mon,tue",
            disabled: "no"
        });
        expect(queues.customRecord(draft).fields).toMatchObject({
            "limit-at": "0M/0M",
            "burst-limit": "0/0",
            "burst-time": "0s/0s"
        });
        expect(queues.customRecord(draft).fields.time).toBe("0s-1d,sun,mon,tue,wed,thu,fri,sat");
    });

    it("validates targets, guarantees, bursts and schedules", () => {
        const ok = (extra: object) =>
            queues.customQueueSchema.safeParse({ ...draft, ...extra }).success;
        expect(ok({})).toBe(true);
        expect(ok({ targets: [] })).toBe(false);
        expect(ok({ targets: ["not-an-address"] })).toBe(false);
        expect(ok({ targets: ["10.20.30.999"] })).toBe(false);
        expect(ok({ guaranteedDown: 50 })).toBe(false);
        expect(ok({ burst: { down: 10, up: 5, seconds: 20 } })).toBe(false);
        expect(ok({ burst: { down: 40, up: 10, seconds: 0 } })).toBe(false);
        expect(ok({ schedule: { days: ["mon"], from: "22:00", to: "06:00" } })).toBe(false);
        expect(ok({ schedule: { days: ["mon"], from: "06:00", to: "22:00" } })).toBe(true);
        expect(ok({ name: "" })).toBe(false);
        expect(ok({ name: "a;b" })).toBe(false);
    });

    it("leaves the caps of the Clients screen alone and they leave ours", () => {
        const withClient = new Map<string, Record<string, string>[]>([
            [
                queues.SIMPLE,
                [
                    {
                        ".id": "*1",
                        name: "polaris-aabbccddeeff",
                        target: "10.20.30.5/32",
                        "max-limit": "5M/20M",
                        comment: "polaris:client:limit:AA:BB:CC:DD:EE:FF"
                    }
                ]
            ]
        ]);
        const state = queues.desiredQueues(withClient, { kind: "save", queue: draft });
        expect(state.owned.some((one) => one.key.startsWith("client:"))).toBe(false);
        expect(reconcile.diff(state, withClient).some((op) => op.kind === "remove")).toBe(false);
        const theirs = rules.desiredRules(asCurrent(state), {
            kind: "limit",
            mac: "AA:BB:CC:DD:EE:FF",
            limit: null
        });
        expect(theirs.scope?.[rules.QUEUE]).toBe("client:");
        expect(reconcile.diff(theirs, asCurrent(state)).some((op) => op.kind === "remove")).toBe(
            false
        );
    });

    it("lists a device cap as a client row with its MAC", () => {
        const rows = queues.readQueues([
            {
                ".id": "*1",
                name: "polaris-aabbccddeeff",
                target: "10.20.30.5/32",
                "max-limit": "5M/20M",
                rate: "1500/3000000",
                comment: "polaris:client:limit:AA:BB:CC:DD:EE:FF"
            },
            { ".id": "*2", name: "operator", target: "10.20.30.0/24", "max-limit": "0/0" }
        ]);
        expect(rows[0]).toMatchObject({
            kind: "client",
            mac: "AA:BB:CC:DD:EE:FF",
            maxDown: 20e6,
            maxUp: 5e6,
            liveDown: 3e6,
            liveUp: 1500
        });
        expect(rows[1]).toMatchObject({ kind: "other", maxDown: null, mac: null });
    });

    it("reads a saved queue back, schedule and burst included", () => {
        const record = queues.customRecord({
            ...draft,
            burst: { down: 40, up: 10, seconds: 20 },
            schedule: { days: ["sat", "sun"], from: "08:00", to: "18:00" }
        });
        const [row] = queues.readQueues([{ ...record.fields, comment: `polaris:${record.key}` }]);
        expect(row).toMatchObject({
            kind: "custom",
            id: "abc123def0",
            maxDown: 20e6,
            burst: { down: 40e6, up: 10e6, seconds: 20 },
            schedule: { days: ["sat", "sun"], from: "08:00", to: "18:00" }
        });
        const [plain] = queues.readQueues([
            { ...queues.customRecord(draft).fields, comment: "polaris:queue:simple:abc123def0" }
        ]);
        expect(plain?.schedule).toBeNull();
        expect(plain?.burst).toBeNull();
    });
});

describe("order", () => {
    it("adds a queue before the smart queue by applying without it first", () => {
        const current = asCurrent(queues.desiredQueues(none, { kind: "smart", lines: [line] }));
        const phases = queues.queuePhases(current, { kind: "save", queue: draft });
        expect(phases).toHaveLength(2);
        expect(phases[0]!.owned.some((one) => one.key.startsWith("queue:smart:"))).toBe(false);
        expect(phases[1]!.owned.some((one) => one.key.startsWith("queue:smart:"))).toBe(true);
    });

    it("is one step when editing a queue that exists or when there is no smart queue", () => {
        expect(queues.queuePhases(none, { kind: "save", queue: draft })).toHaveLength(1);
        const current = asCurrent(queues.desiredQueues(none, { kind: "save", queue: draft }));
        expect(
            queues.queuePhases(current, { kind: "save", queue: { ...draft, down: 30 } })
        ).toHaveLength(1);
    });

    it("applying the same state twice changes nothing", () => {
        const state = queues.desiredQueues(none, { kind: "smart", lines: [line] });
        expect(reconcile.diff(state, asCurrent(state))).toEqual([]);
    });
});

describe("limits", () => {
    it("stops adding past the ceiling but still lets one be edited", () => {
        let current: reconcile.CurrentState = none;
        for (let index = 0; index < queues.MAX_CUSTOM; index++)
            current = asCurrent(
                queues.desiredQueues(current, {
                    kind: "save",
                    queue: { ...draft, id: `q${String(index).padStart(5, "0")}` }
                })
            );
        expect(
            queues.overLimit(current, { kind: "save", queue: { ...draft, id: "newone1234" } })
        ).toBe(true);
        expect(queues.overLimit(current, { kind: "save", queue: { ...draft, id: "q00001" } })).toBe(
            false
        );
    });
});

describe("rates", () => {
    it("reads and says RouterOS rates", () => {
        expect(queues.bitsOf("5M")).toBe(5e6);
        expect(queues.bitsOf("1500k")).toBe(1.5e6);
        expect(queues.bitsOf("2G")).toBe(2e9);
        expect(queues.bitsOf("0")).toBe(0);
        expect(queues.bitsOf("fast")).toBeNull();
        expect(queues.formatRate(940e3)).toBe("940 kbps");
        expect(queues.formatRate(25e6)).toBe("25 Mbps");
        expect(queues.formatRate(1.2e9)).toBe("1.2 Gbps");
        expect(queues.formatRate(null)).toBe("-");
    });
});

describe("keeping queued traffic off FastTrack", () => {
    const counters = { ".id": "*1", chain: "forward", action: "passthrough", dynamic: "true" };
    const fasttrack = { ".id": "*2", chain: "forward", action: "fasttrack-connection" };
    const ours = { ".id": "*9", chain: "forward", action: "accept", comment: queues.FASTTRACK_TAG };

    it("accepts what FastTrack would take just ahead of it while a queue exists", () => {
        expect(queues.fastTrackSteps([counters, fasttrack], true)).toEqual({
            add: {
                chain: "forward",
                "connection-state": "established,related",
                action: "accept",
                comment: queues.FASTTRACK_TAG,
                "place-before": "*2"
            },
            remove: []
        });
    });

    it("keeps a rule already ahead of FastTrack and drops one that fell behind it", () => {
        expect(queues.fastTrackSteps([ours, fasttrack], true)).toEqual({ add: null, remove: [] });
        expect(queues.fastTrackSteps([fasttrack, ours], true).remove).toEqual(["*9"]);
        expect(queues.fastTrackSteps([fasttrack, ours], true).add).not.toBeNull();
    });

    it("writes nothing without a FastTrack rule, or one switched off", () => {
        const off = { ...fasttrack, disabled: "true" };
        for (const filter of [[counters], [off]])
            expect(queues.fastTrackSteps(filter, true)).toEqual({ add: null, remove: [] });
    });

    it("takes the rule away once no queue of ours is left", () => {
        expect(queues.fastTrackSteps([ours, fasttrack], false)).toEqual({
            add: null,
            remove: ["*9"]
        });
    });
});
