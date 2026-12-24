/**
 * The records Polaris writes so a network lets in only who it should and so timed
 * access ends by itself, as the reconcile sees them.
 */

import { describe, expect, it } from "vitest";
import * as reconcile from "@/lib/router/equipment/reconcile";
import * as rules from "@/lib/router/equipment/clients/rules";
import * as records from "@/lib/router/equipment/access/records";
import type { Client } from "@/lib/router/equipment/clients/merge";
import * as store from "@/lib/router/equipment/clients/policy-store";
import { repeaterSize } from "@/lib/router/equipment/access/repeaters";
import { grantInputSchema, hoursSchema } from "@/lib/router/equipment/access/shapes";

const rule = (extra: Partial<store.NetworkAccess> = {}): store.NetworkAccess =>
    store.networkAccessSchema.parse({ iface: "vlan20-ab12", ...extra });

const client = (mac: string, kind: string, extra: Record<string, unknown> = {}) =>
    ({
        mac,
        ips: ["192.0.2.10"],
        ip6: [],
        online: true,
        line: false,
        network: { id: "ab12" },
        device: { kind },
        ...extra
    }) as unknown as Client;

const PC = "AA:11:22:33:44:01";
const PHONE = "AA:11:22:33:44:02";
const none: reconcile.CurrentState = new Map();

describe("who a network lets in", () => {
    const clients = [client(PC, "computer"), client(PHONE, "phone")];

    it("lets in only the kinds named, and never a device that was refused", () => {
        const only = rule({ kinds: ["computer"] });
        expect(Object.keys(records.deriveMembers("ab12", only, clients, new Set()))).toEqual([PC]);
        const refused = rule({ kinds: ["computer"], denied: [PC] });
        expect(records.deriveMembers("ab12", refused, clients, new Set())).toEqual({});
    });

    it("lets in the devices a person approved, whatever their kind", () => {
        const strict = rule({
            kinds: ["computer"],
            strict: true,
            approved: { [PHONE]: { at: 1 } }
        });
        expect(Object.keys(records.deriveMembers("ab12", strict, clients, new Set()))).toEqual([
            PHONE
        ]);
        expect(records.standingOf(strict, clients[0]!, new Set())).toBe("waiting");
        expect(records.standingOf(strict, clients[1]!, new Set())).toBe("allowed");
        expect(records.standingOf(rule({ kinds: ["computer"] }), clients[1]!, new Set())).toBe(
            "refusedKind"
        );
    });

    it("lets in a device with timed access even when the network waits for approval", () => {
        const strict = rule({ strict: true });
        const granted = new Set([PHONE]);
        expect(Object.keys(records.deriveMembers("ab12", strict, clients, new Set(), granted))).toEqual([PHONE]);
        expect(records.standingOf(strict, clients[1]!, new Set(), granted)).toBe("allowed");
        expect(records.standingOf(strict, clients[1]!, new Set())).toBe("waiting");
    });

    it("never keeps out what the network stands on, and ignores other networks and provider ports", () => {
        const strict = rule({ strict: true });
        const ap = client("AA:11:22:33:44:09", "network");
        const other = client("AA:11:22:33:44:08", "computer", { network: { id: "zz99" } });
        const line = client("AA:11:22:33:44:07", "computer", { line: true });
        const members = records.deriveMembers(
            "ab12",
            strict,
            [ap, other, line, ...clients],
            new Set([ap.mac])
        );
        expect(Object.keys(members)).toEqual([ap.mac]);
    });

    it("keeps an approved device that is offline, and drops an unapproved offline one", () => {
        const kinds = rule({ kinds: ["computer", "phone"], approved: { [PC]: { at: 1 } } });
        const away = [
            client(PC, "computer", { online: false }),
            client(PHONE, "phone", { online: false })
        ];
        expect(Object.keys(records.deriveMembers("ab12", kinds, away, new Set()))).toEqual([PC]);
    });
});

describe("a network's rule on the router", () => {
    const access = {
        networks: {
            ab12: rule({
                strict: true,
                extra: ["192.0.2.2"],
                members: { [PC]: { ips: ["192.0.2.10", "192.0.2.11"], ip6: ["2001:db8::10"] } }
            })
        },
        grants: []
    };

    it("is one drop on the network's interface for whoever is not on its list, plus the list", () => {
        const { v4, v6 } = records.networkRecords(access);
        const entry = (address: string) => [
            rules.ADDRESS_LIST,
            `client:an:ab12:${address}`,
            { list: "polaris-n-ab12", address }
        ];
        expect(v4.map((one) => [one.menu, one.key, one.fields])).toEqual([
            [
                rules.RAW,
                "client:acc:net:ab12",
                {
                    chain: "prerouting",
                    "in-interface": "vlan20-ab12",
                    "src-address-list": "!polaris-n-ab12",
                    "dst-address-list": "!polaris-private",
                    action: "drop"
                }
            ],
            entry("192.0.2.2"),
            entry("192.0.2.10"),
            entry("192.0.2.11")
        ]);
        expect(v6[0]!.fields["dst-address-list"]).toBe("!polaris-private6");
        expect(v6[1]!.fields).toEqual({ list: "polaris-n-ab12", address: "2001:db8::10" });
    });

    it("writes nothing for a network with no rule or no interface yet", () => {
        expect(records.networkRecords({ networks: { ab12: rule() }, grants: [] }).v4).toEqual([]);
        const noInterface = rule({ strict: true, iface: "" });
        expect(records.networkRecords({ networks: { ab12: noInterface }, grants: [] }).v4).toEqual(
            []
        );
    });

    it("reaches the reconcile in both families, with the IPv4 drop not copied into IPv6", () => {
        const held = { policies: [], members: {}, access };
        const desired = rules.desiredRules(none, [], held, true, null);
        const keys = desired.owned.map((one) => one.key);
        expect(keys).toContain("client:acc:net:ab12");
        expect(keys.filter((key) => key === "client:v6:acc:net:ab12")).toHaveLength(1);
        expect(
            desired.owned.filter((one) => one.menu === rules.RAW6 && one.fields["src-address"])
        ).toEqual([]);
        expect(keys).toContain("client:private:10.0.0.0/8");
    });
});

describe("timed access", () => {
    const grant: store.Grant = {
        id: "11111111-2222-3333-4444-555555555555",
        mac: PC,
        label: "",
        start: "2026-12-24T15:00",
        end: "2026-12-27T11:00",
        hours: null,
        source: "manual"
    };
    const schedulers = (list: ReturnType<typeof records.grantRecords>) =>
        list.filter((one) => one.menu === records.SCHEDULER);

    it("keeps the device off the internet until its dates begin, with the router opening it", () => {
        const all = records.grantRecords(grant, "2026-12-20T09:30");
        expect(all[0]!.fields).toEqual({
            chain: "prerouting",
            "src-mac-address": PC,
            "dst-address-list": "!polaris-private",
            action: "drop",
            disabled: "no"
        });
        const found = schedulers(all);
        expect(
            found.map((one) => [
                one.fields.name,
                one.fields["start-date"],
                one.fields["start-time"]
            ])
        ).toEqual([
            ["polaris-acc-111111112222-open", "dec/24/2026", "15:00:00"],
            ["polaris-acc-111111112222-close", "dec/27/2026", "11:00:00"]
        ]);
        expect(found[0]!.fields["on-event"]).toContain(
            'comment~"^polaris:client:acc:g:111111112222:gate$"] disabled=yes'
        );
        expect(found[1]!.fields["on-event"]).toContain("disabled=no");
        expect(found[0]!.fields.interval).toBe("0s");
    });

    it("is open inside the dates with only the closing still scheduled, and closed after", () => {
        const inside = records.grantRecords(grant, "2026-12-25T10:00");
        expect(inside[0]!.fields.disabled).toBe("yes");
        expect(schedulers(inside).map((one) => one.key)).toEqual(["client:acc:g:111111112222:close"]);
        const after = records.grantRecords(grant, "2026-12-27T11:00");
        expect(after).toHaveLength(1);
        expect(after[0]!.fields.disabled).toBe("no");
    });

    it("opens nothing, and schedules nothing, when the router's clock is unknown", () => {
        const unknown = records.grantRecords(grant, null);
        expect(unknown).toHaveLength(1);
        expect(unknown[0]!.fields.disabled).toBe("no");
        expect(records.grantState(grant, null)).toBe("unknown");
        expect(records.grantState(grant, "2026-12-20T00:00")).toBe("waiting");
        expect(records.grantState(grant, "2026-12-25T00:00")).toBe("open");
        expect(records.grantState(grant, "2026-12-28T00:00")).toBe("ended");
    });

    it("drops the hours outside the weekly hours, on the router's own clock", () => {
        const days = ["mon", "tue", "wed", "thu", "fri"] as const;
        const hours = { days: [...days], from: "08:00", to: "15:00" };
        expect(records.closedWindows(hours).map((one) => one.time)).toEqual([
            "00:00:00-08:00:00,mon,tue,wed,thu,fri",
            "15:00:00-23:59:59,mon,tue,wed,thu,fri",
            "00:00:00-23:59:59,sat,sun"
        ]);
        const week = [...days, "sat", "sun"] as ("mon" | "sat" | "sun")[];
        expect(records.closedWindows({ ...hours, days: week })).toHaveLength(2);
        const timed = records.grantRecords({ ...grant, hours }, "2026-12-25T10:00");
        expect(timed.filter((one) => one.menu === rules.RAW).map((one) => one.key)).toEqual([
            "client:acc:g:111111112222:gate",
            "client:acc:g:111111112222:h0",
            "client:acc:g:111111112222:h1",
            "client:acc:g:111111112222:h2"
        ]);
    });

    it("is written on the router in both families, its schedulers are Polaris-owned, and it is taken away cleanly", () => {
        const held = { policies: [], members: {}, access: { networks: {}, grants: [grant] } };
        const desired = rules.desiredRules(none, [], held, true, "2026-12-20T09:30");
        expect(desired.menus).toContain(records.SCHEDULER);
        expect(
            desired.owned.some(
                (one) => one.menu === rules.RAW6 && one.key === "client:v6:acc:g:111111112222:gate"
            )
        ).toBe(true);
        const ops = reconcile.diff(desired, new Map([[records.SCHEDULER, []]]));
        expect(ops.filter((one) => one.kind === "add" && one.menu === records.SCHEDULER)).toHaveLength(
            2
        );
        const bare = { policies: [], members: {} };
        const gone = rules.desiredRules(none, [], bare, true, "2026-12-20T09:30");
        expect(gone.owned.filter((one) => one.key.includes("acc:"))).toEqual([]);
    });

    it("reads the router's clock in either date form", () => {
        const at = (date: string) => records.clockStamp({ date, time: "09:30:12" });
        expect(at("2026-12-20")).toBe("2026-12-20T09:30");
        expect(at("dec/20/2026")).toBe("2026-12-20T09:30");
        expect(at("nonsense")).toBeNull();
        expect(records.clockStamp(null)).toBeNull();
    });

    it("validates dates, hours and the device on one schema", () => {
        const base = {
            routerId: "7a3f0c2e-6b1d-4c0e-9a55-3f2d1b8e7c10",
            mac: "aa-11-22-33-44-01",
            start: "2026-12-24T15:00",
            end: "2026-12-27T11:00"
        };
        expect(grantInputSchema.parse(base).mac).toBe(PC);
        expect(grantInputSchema.safeParse({ ...base, end: base.start }).success).toBe(false);
        expect(grantInputSchema.safeParse({ ...base, start: "2026-12-24 15:00" }).success).toBe(
            false
        );
        expect(grantInputSchema.safeParse({ ...base, mac: "nope" }).success).toBe(false);
        expect(hoursSchema.safeParse({ days: ["mon"], from: "22:00", to: "06:00" }).success).toBe(
            false
        );
        expect(hoursSchema.safeParse({ days: [], from: "08:00", to: "15:00" }).success).toBe(false);
    });
});

describe("a repeater", () => {
    it("is a MAC that holds several addresses at once; an ordinary device is not", () => {
        expect(repeaterSize({ ips: ["192.0.2.10"], online: true })).toBe(0);
        const three = ["192.0.2.10", "192.0.2.11", "192.0.2.12"];
        expect(repeaterSize({ ips: three, online: true })).toBe(3);
        expect(repeaterSize({ ips: three.slice(0, 2), online: false })).toBe(0);
    });
});
