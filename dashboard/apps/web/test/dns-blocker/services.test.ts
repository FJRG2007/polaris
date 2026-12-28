/**
 * Blocked services: each one its own list in the engine, its names read from
 * AdGuard's public registry on save. Only the rules that mean exactly a name, or
 * a name and everything under it, survive the conversion - a rule with a
 * modifier read as a plain name would block far more than it says.
 */

import { ENV_VALUE_MAX } from "@polaris/core";
import * as dns from "@/lib/dns-blocker/settings";
import * as render from "@/lib/dns-blocker/render";
import { afterEach, describe, expect, it, vi } from "vitest";

const follow = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({
    follow: (...args: unknown[]) => follow(...args),
    readCapped: async (response: { text: string }) => new TextEncoder().encode(response.text)
}));

let kept: string | null = null;
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async () => (kept === null ? null : { value: kept }),
            upsert: async ({ update }: { update: { value: string } }) => {
                kept = update.value;
            }
        }
    }
}));

const registry = await import("@/lib/dns-blocker/services-registry");
const catalog = await import("@/lib/dns-blocker/services-catalog");

const REGISTRY = {
    blocked_services: [
        {
            id: "youtube",
            name: "YouTube",
            rules: ["||youtube.com^", "||YouTu.be^", "|exact.ytimg.com^", "||youtube.com^"]
        },
        {
            id: "netflix",
            name: "Netflix",
            rules: [
                "||netflix.com^",
                "||dualstack.apiproxy-*.amazonaws.com^",
                "||amazonaws.com^$dnstype=~CNAME",
                "/_spotify-connect._tcp.local/",
                "||slack-files.com ^"
            ]
        },
        { id: "tiktok", name: "TikTok", rules: ["||tiktok.com^"] }
    ]
};

function settings(patch: Partial<dns.DnsSettings> = {}): dns.DnsSettings {
    return {
        ...dns.DEFAULT_DNS_SETTINGS,
        serviceDomains: { youtube: ["*.youtube.com", "*.youtu.be"], tiktok: ["*.tiktok.com"] },
        ...patch
    };
}

type Blocking = {
    denylists: Record<string, string[]>;
    clientGroupsBlock: Record<string, string[]>;
    listSchedules?: Record<string, string[]>;
};
const blocking = (value: dns.DnsSettings) =>
    render.blockyConfig(value, new Date("2026-07-01T12:00:00Z")).blocking as Blocking;

afterEach(() => follow.mockReset());

describe("namesFromRules", () => {
    it("keeps names and wildcards, and drops modifiers, inner wildcards and regexes", () => {
        expect(registry.namesFromRules(REGISTRY.blocked_services[1]!.rules)).toEqual([
            "*.netflix.com"
        ]);
        expect(registry.namesFromRules(REGISTRY.blocked_services[0]!.rules)).toEqual([
            "*.youtube.com",
            "*.youtu.be",
            "exact.ytimg.com"
        ]);
    });

    it("reads only the wanted services, and nothing from an answer that is not the registry", () => {
        expect(registry.namesFromRegistry(REGISTRY, ["tiktok", "steam"]).services).toEqual({
            tiktok: ["*.tiktok.com"]
        });
        expect(registry.namesFromRegistry({ services: [] }, ["tiktok"]).services).toEqual({});
    });
});

describe("fetchRegistry", () => {
    it("reads the registry through the guarded fetch", async () => {
        follow.mockResolvedValue({ ok: true, text: JSON.stringify(REGISTRY) });
        await expect(registry.fetchRegistry()).resolves.toEqual(REGISTRY);
        expect(String(follow.mock.calls[0]?.[0])).toBe(registry.SERVICES_REGISTRY_URL);
    });

    it("is null offline, on an error answer, or when the answer is not the registry", async () => {
        follow.mockResolvedValue(null);
        await expect(registry.fetchRegistry()).resolves.toBeNull();
        follow.mockResolvedValue({ ok: false, text: "" });
        await expect(registry.fetchRegistry()).resolves.toBeNull();
        follow.mockResolvedValue({ ok: true, text: JSON.stringify({ services: [] }) });
        await expect(registry.fetchRegistry()).resolves.toBeNull();
        follow.mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(registry.fetchRegistry()).resolves.toBeNull();
    });
});

describe("registry catalog", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="M0 0h2v2z"/></svg>';

    it("keeps a plain drawing and refuses anything that runs or loads", () => {
        expect(registry.safeIcon(svg)).toBe(svg);
        for (const bad of [
            '<svg onload="x()"></svg>',
            "<svg><script>x()</script></svg>",
            '<svg><image href="https://example.test/a.png"/></svg>',
            "<svg><foreignObject></foreignObject></svg>",
            "<img src=x>",
            ""
        ])
            expect(registry.safeIcon(bad)).toBe("");
    });

    it("skips a malformed entry and keeps the rest", () => {
        const services = registry.registryServices({
            blocked_services: [
                { id: "Bad Id", rules: [] },
                { id: "steam", group: "gaming", rules: ["||steam.test^"], icon_svg: svg }
            ]
        });
        expect(services?.map((service) => service.id)).toEqual(["steam"]);
    });

    it("gathers every service of a wanted group", () => {
        const found = registry.namesFromRegistry(
            {
                blocked_services: [
                    { id: "a", group: "gaming", rules: ["||a.test^"] },
                    { id: "b", group: "gaming", rules: ["||b.test^"] },
                    { id: "c", group: "ai", rules: ["||c.test^"] }
                ]
            },
            [],
            ["gaming"]
        );
        expect(found.categories).toEqual({ gaming: ["*.a.test", "*.b.test"] });
    });
});

describe("rendered services", () => {
    it("gives each service in use a list of its own, blocked by default when on", () => {
        const config = blocking(settings({ services: ["youtube"] }));
        expect(config.denylists["service-youtube"]).toEqual(["*.youtube.com\n*.youtu.be\n"]);
        expect(config.denylists["service-tiktok"]).toBeUndefined();
        expect(config.clientGroupsBlock.default).toEqual([
            "ads",
            "malware",
            "service-youtube",
            "polaris"
        ]);
    });

    it("lets a device group block a service nobody else does", () => {
        const config = blocking(
            settings({
                clientGroups: [
                    dns.dnsClientGroupSchema.parse({
                        name: "Kids",
                        clients: ["kids-*"],
                        categories: [],
                        services: ["tiktok"]
                    })
                ]
            })
        );
        expect(config.denylists["service-tiktok"]).toBeTruthy();
        expect(config.clientGroupsBlock.default).not.toContain("service-tiktok");
        expect(config.clientGroupsBlock["kids-*"]).toEqual(["service-tiktok", "polaris"]);
    });

    it("leaves out a service whose names were never downloaded", () => {
        const config = blocking(settings({ services: ["steam"] }));
        expect(Object.keys(config.denylists)).not.toContain("service-steam");
        expect(config.clientGroupsBlock.default).not.toContain("service-steam");
    });

    it("can be scheduled like a category", () => {
        const config = blocking(
            settings({
                services: ["youtube"],
                schedules: [
                    {
                        lists: ["service-youtube"],
                        days: ["mon"],
                        start: "",
                        end: "",
                        mode: "block"
                    }
                ],
                timeZone: "UTC"
            })
        );
        expect(config.listSchedules).toEqual({ "service-youtube": ["polaris-1-1"] });
    });

    it("still fits the one environment value with every service on", () => {
        // About the registry's real size: every offered service is ~19 KB of names.
        const names = Array.from({ length: 20 }, (_, at) => `*.cdn${at}.service-example.com`);
        const all = dns.DNS_SERVICES.map((service) => service.id);
        const encoded = render.encodeBlockyConfig(
            settings({
                services: all,
                serviceDomains: Object.fromEntries(all.map((id) => [id, names])),
                safeSearch: true
            })
        );
        expect(encoded.length).toBeLessThan(ENV_VALUE_MAX);
    });
});

describe("service settings", () => {
    it("drops malformed services and names that are not names when read back", () => {
        const read = dns.readDnsSettings({
            services: ["youtube", "My Space"],
            serviceDomains: {
                youtube: ["*.youtube.com", "/re/", "not a name"],
                "My Space": ["x.com"]
            }
        });
        expect(read.services).toEqual(["youtube"]);
        expect(read.serviceDomains).toEqual({ youtube: ["*.youtube.com"] });
    });

    it("reads a group saved before services existed", () => {
        const read = dns.readDnsSettings({
            clientGroups: [{ name: "Kids", clients: ["10.0.0.9"], categories: ["social"] }]
        });
        expect(read.clientGroups).toEqual([
            {
                name: "Kids",
                clients: ["10.0.0.9"],
                categories: ["social"],
                services: [],
                serviceCategories: [],
                schedules: []
            }
        ]);
    });

    it("offers the services in use, for everybody or a group, to schedules", () => {
        expect(
            dns.dnsSchedulableLists({
                sources: ["hagezi-social"],
                customLists: [],
                services: ["youtube"],
                serviceCategories: ["gaming"],
                clientGroups: [
                    dns.dnsClientGroupSchema.parse({
                        name: "K",
                        clients: ["k"],
                        categories: [],
                        services: ["tiktok"]
                    })
                ]
            })
        ).toEqual(
            ["social", "service-tiktok", "service-youtube", "services-gaming"]
        );
    });

    it("offers each service once, by a registry-style id", () => {
        expect(new Set(dns.DNS_SERVICES.map((service) => service.id)).size).toBe(
            dns.DNS_SERVICES.length
        );
        expect(dns.DNS_SERVICES.every((service) => /^[a-z0-9_]+$/.test(service.id))).toBe(true);
    });
});

describe("resolveServiceNames", () => {
    const using = { services: ["youtube"], serviceCategories: [], clientGroups: [] };
    const fresh = { youtube: ["*.youtube.com", "*.youtu.be"] };
    const kept = (names: Record<string, string[]>) => ({ names, categoryNames: {} });
    const online = () => vi.fn(async () => REGISTRY as unknown);
    const offline = () => vi.fn(async () => null as unknown);

    it("downloads the names again on every save", async () => {
        await expect(
            registry.resolveServiceNames(using, kept({ youtube: ["old.example"] }), online())
        ).resolves.toEqual({
            names: { youtube: ["*.youtube.com", "*.youtu.be", "exact.ytimg.com"] },
            categoryNames: {}
        });
    });

    it("keeps the last names offline, and refuses a service it never had names for", async () => {
        await expect(
            registry.resolveServiceNames(using, kept(fresh), offline())
        ).resolves.toEqual({ names: fresh, categoryNames: {} });
        await expect(registry.resolveServiceNames(using, kept({}), offline())).resolves.toEqual({
            refusal: "servicesOffline"
        });
    });

    it("refuses a service the registry no longer has", async () => {
        await expect(
            registry.resolveServiceNames(
                { ...using, services: ["myspace", "tiktok"] },
                kept({}),
                online()
            )
        ).resolves.toEqual({ refusal: "servicesMissing" });
    });

    it("asks nothing when nothing is in use", async () => {
        const fetch = online();
        await expect(
            registry.resolveServiceNames({ ...using, services: [] }, kept(fresh), fetch)
        ).resolves.toEqual({ names: {}, categoryNames: {} });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("serviceCatalog", () => {
    it("is read once, kept, and answered from the kept copy offline", async () => {
        const fetch = vi.fn(async () => REGISTRY as unknown);
        catalog.forgetServiceCatalog();
        const first = await catalog.serviceCatalog(fetch);
        expect(first.map((service) => service.id)).toEqual(["youtube", "netflix", "tiktok"]);
        expect(first[0]).toEqual({ id: "youtube", name: "YouTube", group: "", icon: "" });
        await catalog.serviceCatalog(fetch);
        expect(fetch).toHaveBeenCalledTimes(1);
        catalog.forgetServiceCatalog();
        await expect(catalog.serviceCatalog(async () => null)).resolves.toEqual(first);
    });
});
