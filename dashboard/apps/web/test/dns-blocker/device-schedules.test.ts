/**
 * Hours per device group and allowed hours, checked in what the engine is given:
 * which lists each device blocks with, and which schedules switch them.
 */

import { describe, expect, it } from "vitest";
import * as dns from "@/lib/dns-blocker/settings";
import * as render from "@/lib/dns-blocker/render";
import { neverBlocking, engineSchedules } from "@/lib/dns-blocker/schedules";

type Blocking = {
    denylists: Record<string, string[]>;
    clientGroupsBlock: Record<string, string[]>;
    schedules?: Record<string, { weekdays: string[]; start?: string; end?: string }>;
    listSchedules?: Record<string, string[]>;
};

const blocking = (value: dns.DnsSettings) =>
    render.blockyConfig(value, new Date("2026-07-01T12:00:00Z")).blocking as Blocking;

const hours = (patch: Partial<dns.DnsSchedule>) =>
    dns.dnsScheduleSchema.parse({
        lists: ["adult"],
        days: [...dns.DNS_WEEKDAYS],
        start: "23:00",
        end: "02:00",
        ...patch
    });

const group = (patch: Record<string, unknown>) =>
    dns.dnsClientGroupSchema.parse({
        name: "Office",
        clients: ["10.0.0.9"],
        categories: ["adult"],
        ...patch
    });

const base: dns.DnsSettings = {
    ...dns.DEFAULT_DNS_SETTINGS,
    sources: ["hagezi-nsfw"].filter((id) => dns.DNS_LIST_SOURCES.some((item) => item.id === id)),
    customLists: [{ url: "https://lists.example.test/adult.txt", category: "adult" }],
    timeZone: "UTC"
};

describe("a device group with its own hours", () => {
    it("blocks everywhere, and on those devices lets through only in the allowed hours", () => {
        const config = blocking({
            ...base,
            clientGroups: [group({ schedules: [hours({ mode: "allow" })] })]
        });
        expect(config.clientGroupsBlock.default).toContain("adult");
        expect(config.clientGroupsBlock["10.0.0.9"]).toContain("adult--1");
        expect(config.clientGroupsBlock["10.0.0.9"]).not.toContain("adult");
        expect(config.denylists["adult--1"]).toEqual(config.denylists.adult);
        // The network's copy has no hours: it blocks all day.
        expect(config.listSchedules?.adult).toBeUndefined();
        const names = config.listSchedules?.["adult--1"] ?? [];
        const written = names.map((name) => config.schedules![name]!);
        // Blocked from 02:00 to 23:00 every day, and nothing across midnight.
        expect(written).toEqual([
            { weekdays: [...dns.DNS_WEEKDAYS], start: "02:00", end: "23:00" }
        ]);
    });

    it("is left out of the list altogether when allowed all week", () => {
        const always = hours({ mode: "allow", start: "", end: "" });
        const config = blocking({ ...base, clientGroups: [group({ schedules: [always] })] });
        expect(config.clientGroupsBlock["10.0.0.9"]).toEqual(["polaris"]);
        expect(neverBlocking([always])).toEqual(new Set(["adult"]));
        expect(blocking({ ...base, schedules: [always] }).clientGroupsBlock.default).not.toContain(
            "adult"
        );
    });
});

describe("allowed hours", () => {
    it("block the rest of the week, across the Sunday night", () => {
        const written = engineSchedules(
            [hours({ mode: "allow", days: ["sun"], start: "22:00", end: "01:00" })],
            "UTC",
            new Set(["adult"]),
            new Date("2026-07-01T12:00:00Z")
        )!;
        const all = Object.values(written.schedules);
        // Monday is free until 01:00, Sunday until 22:00.
        expect(all).toContainEqual({ weekdays: ["mon"], start: "01:00", end: "00:00" });
        expect(all).toContainEqual({ weekdays: ["sun"], start: "00:00", end: "22:00" });
    });

    it("read a schedule saved before there was a choice as blocking hours", () => {
        const read = dns.readDnsSettings({
            schedules: [{ lists: ["social"], days: ["mon"], start: "21:00", end: "07:00" }]
        });
        expect(read.schedules[0]?.mode).toBe("block");
    });
});

describe("groups blocked whole", () => {
    it("are files, so a new service needs no deploy", () => {
        const settings: dns.DnsSettings = {
            ...base,
            serviceCategories: ["gaming"],
            serviceCategoryDomains: { gaming: ["*.a.test"] }
        };
        const config = blocking(settings);
        expect(config.clientGroupsBlock.default).toContain("services-gaming");
        const [path] = config.denylists["services-gaming"]!;
        expect(render.serviceFiles(settings).get(path!)).toContain("*.a.test");
        const grown = { ...settings, serviceCategoryDomains: { gaming: ["*.a.test", "*.b.test"] } };
        expect(render.renderBlockyConfig(grown, new Date(0))).toBe(
            render.renderBlockyConfig(settings, new Date(0))
        );
    });

    it("write every service as a file once they are too large to travel inline", () => {
        const names = Array.from({ length: 900 }, (_, at) => `*.cdn${at}.example-service.test`);
        const settings: dns.DnsSettings = {
            ...base,
            services: ["youtube", "steam"],
            serviceDomains: { youtube: names, steam: names }
        };
        const [entry] = blocking(settings).denylists["service-steam"]!;
        expect(entry).not.toContain("\n");
        expect(render.serviceFiles(settings).has(entry!)).toBe(true);
    });
});
