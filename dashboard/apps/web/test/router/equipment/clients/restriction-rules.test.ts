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
    it("puts blocks first, then the drops, then the list of local ranges they leave alone", () => {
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
            "deny",
            "private",
            "private",
            "private"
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

    it("reads the durations RouterOS may print in place of clock times", () => {
        const read = rules.readRules(
            [
                row(`client:deny:${MAC}:internet:a:0`, { time: "22h-23h59m59s,fri,sun" }),
                row(`client:deny:${MAC}:internet:b:0`, { time: "0s-8h,sat,mon" })
            ],
            []
        );
        expect(read.restrictions.get(MAC)!.schedule).toEqual({
            days: ["fri", "sun"],
            from: "22:00",
            to: "08:00"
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

    it("reads durations and clock times alike", () => {
        expect(reconcile.normalizeTime("22h-23h59m59s,mon,tue")).toBe("22:00:00-23:59:59,mon,tue");
        expect(reconcile.normalizeTime("0s-8h")).toBe("00:00:00-08:00:00");
        expect(reconcile.normalizeTime("bogus")).toBe("bogus");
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

describe("policies on the router", () => {
    const ID = "70fb2488-853f-4c01-aa71-607a44e2539f";
    const short = ID.replace(/-/g, "").slice(0, 12);
    const store = (members: number, limit: boolean) => ({
        policies: [
            {
                id: ID,
                name: "Kids",
                restriction: { scope: "internet" as const, destinations: [], schedule: null },
                limit: limit ? { down: 5, up: 2 } : null
            }
        ],
        members: Object.fromEntries(
            Array.from({ length: members }, (_, index) => {
                const hi = Math.floor(index / 65536);
                const mid = Math.floor(index / 256) % 256;
                const lo = index % 256;
                const hex = (value: number) => value.toString(16).padStart(2, "0").toUpperCase();
                return [
                    `AA:11:22:${hex(hi)}:${hex(mid)}:${hex(lo)}`,
                    { policy: ID, ips: [`10.${hi}.${mid}.${lo}`], ip6: [] as string[] }
                ];
            })
        )
    });

    it("is one set of rules however many devices belong to it", () => {
        const desired = rules.desiredRules(none, [], store(5000, false));
        expect(desired.owned.filter((one) => one.menu === rules.RAW)).toHaveLength(1);
        expect(desired.owned.filter((one) => one.key.startsWith("client:pm:"))).toHaveLength(5000);
        expect(desired.owned.filter((one) => one.menu === rules.QUEUE)).toHaveLength(0);
    });

    it("leaves a device with no address out, and a cap of its own over the policy's", () => {
        const held = store(2, true);
        const [first, second] = Object.keys(held.members);
        held.members[first!]!.ips = [];
        const desired = rules.desiredRules(
            none,
            { kind: "limit", mac: second!, limit: { down: 50, up: 20, ip: "10.0.0.1" } },
            held
        );
        const queues = desired.owned.filter((one) => one.menu === rules.QUEUE);
        expect(queues.map((one) => one.key)).toEqual([`client:limit:${second}`]);
        expect(queues[0]!.fields["max-limit"]).toBe("20M/50M");
        expect(
            desired.owned.filter((one) => one.key.startsWith("client:pm:")).map((one) => one.key)
        ).toEqual([`client:pm:${short}:10.0.0.1`]);
    });

    it("covers every address of a device, in its list and under its one queue", () => {
        const held = store(1, true);
        Object.values(held.members)[0]!.ips = ["10.0.0.1", "10.0.0.9"];
        const desired = rules.desiredRules(none, [], held);
        const listed = desired.owned.filter((one) => one.key.startsWith("client:pm:"));
        expect(listed.map((one) => one.fields.address)).toEqual(["10.0.0.1", "10.0.0.9"]);
        const queues = desired.owned.filter((one) => one.menu === rules.QUEUE);
        expect(queues.map((one) => one.fields.target)).toEqual(["10.0.0.1/32,10.0.0.9/32"]);
    });

    it("notices a schedule taken off a rule that keeps its name", () => {
        const timed = store(0, false);
        timed.policies[0]!.restriction = {
            ...timed.policies[0]!.restriction,
            schedule: { days: ALL_DAYS, from: "09:00", to: "17:00" }
        } as never;
        const current: reconcile.CurrentState = new Map([
            [
                rules.RAW,
                rules
                    .desiredRules(none, [], timed)
                    .owned.filter((one) => one.menu === rules.RAW)
                    .map((one, index) => ({
                        ".id": `*${index}`,
                        ...one.fields,
                        comment: `polaris:${one.key}`
                    }))
            ]
        ]);
        const ops = reconcile
            .diff(rules.desiredRules(current, [], store(0, false)), current)
            .filter((op) => op.menu === rules.RAW);
        expect(ops.map((op) => op.kind)).toEqual(["remove", "add"]);
    });

    it("is applied in batches: the list before the rules that use it, and emptied after them", () => {
        const held = store(250, false);
        const made = rules.desiredRules(none, [], held);
        const joining = reconcile.inBatches(reconcile.diff(made, none), made.lists!);
        expect(joining.map((one) => one.length)).toEqual([100, 100, 54]);
        expect(joining.at(-1)!.at(-1)!.menu).toBe(rules.RAW);

        const current: reconcile.CurrentState = new Map(
            made.menus.map((menu) => [
                menu,
                made.owned
                    .filter((one) => one.menu === menu)
                    .map((one, index) => ({
                        ".id": `*${index}`,
                        ...one.fields,
                        comment: `polaris:${one.key}`
                    }))
            ])
        );
        const gone = rules.desiredRules(current, [], { policies: [], members: {} });
        const leaving = reconcile.inBatches(reconcile.diff(gone, current), gone.lists!);
        expect(leaving[0]![0]!.menu).toBe(rules.RAW);
        expect(leaving.flat()).toHaveLength(254);
        expect(leaving.every((one) => one.length <= reconcile.BATCH_OPS)).toBe(true);
    });

    it("keeps a device's own restriction beside its policy's", () => {
        const held = store(1, false);
        const mac = Object.keys(held.members)[0]!;
        const desired = rules.desiredRules(
            none,
            { kind: "restrict", mac, restriction: everything },
            held
        );
        const keys = desired.owned.map((one) => one.key);
        expect(keys.some((key) => key.startsWith(`client:deny:${mac}:everything`))).toBe(true);
        expect(keys.some((key) => key.startsWith("client:policy:"))).toBe(true);
    });
});

describe("the address list shared with the WAN plan", () => {
    const LIST = "/ip/firewall/address-list";
    const entry = (key: string) => ({
        ".id": "*1",
        list: "x",
        address: "192.0.2.9",
        comment: `polaris:${key}`
    });

    it("is never emptied of a device's entries by the WAN plan's apply, nor of the WAN's by ours", () => {
        const current: reconcile.CurrentState = new Map([
            [LIST, [entry("client:pm:abc:AA:11:22:33:44:01"), entry("wan:local:10.0.0.0/8")]] // enigma:allow-private-value - RFC 1918 range
        ]);
        const wan: reconcile.DesiredState = {
            menus: [LIST],
            owned: [],
            foreign: [],
            ordered: [],
            scope: { [LIST]: "wan:" },
            writable: { [LIST]: ["list", "address"] }
        };
        const removed = reconcile
            .diff(wan, current)
            .map((op) => (op.kind === "remove" ? op.before.comment : ""));
        expect(removed).toEqual(["polaris:wan:local:10.0.0.0/8"]); // enigma:allow-private-value - RFC 1918 range
        const ours = rules.desiredRules(current, [], { policies: [], members: {} });
        const gone = reconcile
            .diff(ours, current)
            .flatMap((op) => (op.kind === "remove" ? [op.before.comment] : []));
        expect(gone).toEqual(["polaris:client:pm:abc:AA:11:22:33:44:01"]);
    });
});

describe("the IPv6 twin of each rule", () => {
    it("mirrors blocks and restrictions by MAC, and leaves IPv4 places without a twin", () => {
        const desired = rules.desiredRules(
            none,
            [
                { kind: "block", mac: OTHER, on: true },
                {
                    kind: "restrict",
                    mac: MAC,
                    restriction: { scope: "internet", destinations: [], schedule: null }
                },
                {
                    kind: "restrict",
                    mac: OTHER,
                    restriction: {
                        scope: "destinations",
                        destinations: ["203.0.113.7"],
                        schedule: null
                    }
                }
            ],
            undefined,
            true
        );
        const six = desired.owned.filter((one) => one.menu === rules.RAW6);
        expect(six.map((one) => one.key)).toEqual([
            `client:v6:block:${OTHER}`,
            `client:v6:deny:${MAC}:internet:a:0`
        ]);
        expect(six[1]!.fields["dst-address-list"]).toBe("!polaris-private6");
        expect(desired.menus).toContain(rules.RAW6);
        expect(desired.ahead).toContain(rules.RAW6);
    });

    it("writes nothing for IPv6 on a router without it", () => {
        const desired = rules.desiredRules(none, { kind: "block", mac: MAC, on: true });
        expect(desired.owned.some((one) => one.menu === rules.RAW6)).toBe(false);
        expect(desired.menus).not.toContain(rules.RAW6);
    });
});
