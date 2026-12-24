/**
 * An address measured by one external site is refused for another: on add, and
 * on edit, where the site being edited keeps its own.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@polaris/db", () => ({
    prisma: { analyticsSite: { findMany: (...args: unknown[]) => findMany(...args) } }
}));
vi.mock("@/lib/setting-store", () => ({ getSetting: vi.fn(), setSetting: vi.fn() }));

import { externalSiteWithHost, ownedExternalHosts } from "@/lib/analytics-service";

const OWNER = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([
        {
            scopeId: `${OWNER}:aaaaaaaaaaaa`,
            name: "Shop",
            hostnames: JSON.stringify(["Shop.Example.com"])
        },
        {
            scopeId: `${OWNER}:bbbbbbbbbbbb`,
            name: "Blog",
            hostnames: JSON.stringify(["blog.example.com"])
        },
        { scopeId: `${OWNER}:cccccccccccc`, name: "Broken", hostnames: "not json" }
    ]);
});

describe("an address already measured", () => {
    it("lists the owner's sites with lowercased hostnames, bounded and scoped to the owner", async () => {
        const sites = await ownedExternalHosts(OWNER);
        expect(sites.map((one) => one.hostnames)).toEqual([
            ["shop.example.com"],
            ["blog.example.com"],
            []
        ]);
        const query = findMany.mock.calls[0]![0] as { where: unknown; take: number };
        expect(query.where).toEqual({
            scopeType: "external",
            scopeId: { startsWith: `${OWNER}:` }
        });
        expect(query.take).toBeGreaterThan(0);
    });

    it("names the site that already measures it, whatever the case", async () => {
        expect(await externalSiteWithHost(OWNER, "shop.example.com")).toBe("Shop");
        expect(await externalSiteWithHost(OWNER, " BLOG.example.com ")).toBe("Blog");
        expect(await externalSiteWithHost(OWNER, "new.example.com")).toBeNull();
        expect(await externalSiteWithHost(OWNER, "")).toBeNull();
    });

    it("lets the site being edited keep its own address, but not take another's", async () => {
        expect(
            await externalSiteWithHost(OWNER, "shop.example.com", `${OWNER}:aaaaaaaaaaaa`)
        ).toBeNull();
        expect(await externalSiteWithHost(OWNER, "blog.example.com", `${OWNER}:aaaaaaaaaaaa`)).toBe(
            "Blog"
        );
    });
});
