/**
 * The records Polaris writes for one device - a block and a speed cap - as the
 * reconcile sees them: what is added, what is left alone, the undo script, and
 * how the router's own replies are read back.
 */

import { describe, expect, it } from "vitest";
import * as reconcile from "@/lib/router/equipment/reconcile";
import * as rules from "@/lib/router/equipment/clients/rules";

const MAC = "AA:11:22:33:44:01";
const OTHER = "AA:11:22:33:44:02";

const none: reconcile.CurrentState = new Map();

const raw = (mac: string, extra: Record<string, string> = {}) => ({
    ".id": "*A",
    chain: "prerouting",
    "src-mac-address": mac,
    action: "drop",
    comment: `polaris:client:block:${mac}`,
    ...extra
});

const queue = (mac: string, extra: Record<string, string> = {}) => ({
    ".id": "*B",
    name: rules.queueName(mac),
    target: "192.0.2.20/32",
    "max-limit": "5M/20M",
    comment: `polaris:client:limit:${mac}`,
    ...extra
});

describe("a block", () => {
    it("drops what the MAC sends, ahead of the operator's own raw rules", () => {
        const desired = rules.desiredRules(none, { kind: "block", mac: MAC, on: true });
        expect(desired.ahead).toContain(rules.RAW);
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, [{ ".id": "*9", chain: "prerouting", action: "accept", comment: "mine" }]],
            [rules.QUEUE, []]
        ]);
        const ops = reconcile.diff(desired, current);
        expect(ops).toEqual([
            {
                kind: "add",
                menu: rules.RAW,
                key: `client:block:${MAC}`,
                fields: {
                    chain: "prerouting",
                    "src-mac-address": MAC,
                    action: "drop",
                    comment: `polaris:client:block:${MAC}`
                },
                placeBefore: "*9"
            }
        ]);
    });

    it("is taken off by removing exactly that rule, and nothing else", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, [raw(MAC), raw(OTHER, { ".id": "*C" })]],
            [rules.QUEUE, [queue(MAC)]]
        ]);
        const desired = rules.desiredRules(current, { kind: "block", mac: MAC, on: false });
        const ops = reconcile.diff(desired, current);
        expect(ops).toMatchObject([{ kind: "remove", menu: rules.RAW, id: "*A" }]);
        expect(ops).toHaveLength(1);
    });

    it("is put back ahead of an operator's rule it ended up behind", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, [{ ".id": "*9", chain: "prerouting", action: "accept" }, raw(MAC)]],
            [rules.QUEUE, []]
        ]);
        const desired = rules.desiredRules(current, { kind: "block", mac: MAC, on: true });
        expect(reconcile.diff(desired, current)).toMatchObject([
            { kind: "remove", id: "*A" },
            { kind: "add", key: `client:block:${MAC}`, placeBefore: "*9" }
        ]);
    });

    it("changes nothing when it is already in place", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, [raw(MAC)]],
            [rules.QUEUE, []]
        ]);
        const desired = rules.desiredRules(current, { kind: "block", mac: MAC, on: true });
        expect(reconcile.diff(desired, current)).toEqual([]);
    });

    it("does not touch records that are not its own", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, [{ ".id": "*9", chain: "prerouting", action: "accept", comment: "mine" }]],
            [rules.QUEUE, [{ ".id": "*8", name: "office", target: "10.99.0.0/24" }]]
        ]);
        const desired = rules.desiredRules(current, { kind: "block", mac: MAC, on: false });
        expect(reconcile.diff(desired, current)).toEqual([]);
    });

    it("has an undo script that removes the rule it added", () => {
        const desired = rules.desiredRules(none, { kind: "block", mac: MAC, on: true });
        const ops = reconcile.diff(desired, new Map());
        expect(reconcile.inverseScript(ops)).toContain(
            `/ip firewall raw remove [find comment="polaris:client:block:${MAC}"]`
        );
    });
});

describe("a speed cap", () => {
    const limit = { ip: "192.0.2.20", down: 20, up: 5 };

    it("is a simple queue on the address, upload first", () => {
        const desired = rules.desiredRules(none, { kind: "limit", mac: MAC, limit });
        const [add] = reconcile.diff(desired, new Map([[rules.QUEUE, []]]));
        expect(add).toMatchObject({
            kind: "add",
            menu: rules.QUEUE,
            fields: {
                name: "polaris-aa1122334401",
                target: "192.0.2.20/32",
                "max-limit": "5M/20M"
            }
        });
    });

    it("is changed in place when the numbers change, not added twice", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, []],
            [rules.QUEUE, [queue(MAC)]]
        ]);
        const desired = rules.desiredRules(current, {
            kind: "limit",
            mac: MAC,
            limit: { ...limit, down: 50 }
        });
        const ops = reconcile.diff(desired, current);
        // Queues are read in order, so a change replaces ours as a sequence.
        expect(ops.filter((op) => op.kind === "add")).toHaveLength(1);
        expect(ops.find((op) => op.kind === "add")).toMatchObject({
            fields: { "max-limit": "5M/50M" }
        });
    });

    it("is lifted by removing the queue", () => {
        const current: reconcile.CurrentState = new Map([
            [rules.RAW, []],
            [rules.QUEUE, [queue(MAC)]]
        ]);
        const desired = rules.desiredRules(current, { kind: "limit", mac: MAC, limit: null });
        expect(reconcile.diff(desired, current)).toMatchObject([
            { kind: "remove", menu: rules.QUEUE, id: "*B" }
        ]);
    });
});

describe("the limit's schema", () => {
    it("takes whole megabits from 1 to 10000", () => {
        expect(rules.limitSchema.safeParse({ down: 20, up: 5 }).success).toBe(true);
        expect(rules.limitSchema.safeParse({ down: 0, up: 5 }).success).toBe(false);
        expect(rules.limitSchema.safeParse({ down: 10_001, up: 5 }).success).toBe(false);
        expect(rules.limitSchema.safeParse({ down: 2.5, up: 5 }).success).toBe(false);
        expect(rules.limitSchema.safeParse({ down: "20", up: 5 }).success).toBe(false);
    });
});

describe("readRules", () => {
    it("finds the blocked MACs and the caps with what they have moved", () => {
        const read = rules.readRules(
            [raw(MAC), raw(OTHER, { disabled: "true" }), { comment: "mine" }],
            [queue(MAC, { bytes: "100/250" }), queue(OTHER, { "max-limit": "1500k/3M" })]
        );
        expect([...read.blocked]).toEqual([MAC]);
        expect(read.limits.get(MAC)).toEqual({ up: 5, down: 20, bytes: 350 });
        // A queue Polaris did not write in its own units is not read as one of its caps.
        expect(read.limits.has(OTHER)).toBe(false);
    });
});
