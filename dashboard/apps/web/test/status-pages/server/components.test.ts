/**
 * Components: manual status, partial and major outages, groups, hidden ones,
 * the history window and reordering.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusPage: { findFirst: vi.fn() },
    statusComponent: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    $transaction: vi.fn()
}));
vi.mock("@polaris/db", () => ({ prisma }));

import { moveComponent } from "@polaris-app/status-pages/src/lib/manage";
import { publicStatusPage } from "@polaris-app/status-pages/src/lib/public";
import { componentInput } from "@polaris-app/status-pages/src/model/schemas";
import { groupOpen, moved } from "@polaris-app/status-pages/src/model/components";
import { componentState, pageState } from "@polaris-app/status-pages/src/model/uptime";

const now = new Date("2026-03-10T12:00:00Z");
const PAGE_ID = "01900000-0000-7000-8000-000000000001";

function component(id: string, extra: object = {}) {
    return {
        id,
        name: id,
        description: "",
        groupId: null,
        statusOverride: null,
        link: "",
        tags: [],
        monitors: [],
        ...extra
    };
}

describe("component state", () => {
    it("tells a partial outage from a major one", () => {
        expect(componentState(["down", "up"], false)).toBe("partial");
        expect(componentState(["down", "down"], false)).toBe("down");
        expect(pageState(["degraded", "partial", "operational"])).toBe("partial");
    });

    it("takes the status set by hand over the checks and maintenance", () => {
        expect(componentState(["up"], false, "down")).toBe("down");
        expect(componentState([], true, "degraded")).toBe("degraded");
        expect(componentState(["down"], false, "nonsense")).toBe("down");
    });
});

describe("groups", () => {
    it("opens by its setting, or while something in it is wrong", () => {
        expect(groupOpen("expanded", [])).toBe(true);
        expect(groupOpen("collapsed", ["down"])).toBe(false);
        expect(groupOpen("incident", ["operational", "unknown"])).toBe(false);
        expect(groupOpen("incident", ["operational", "partial"])).toBe(true);
    });

    it("moves one step, and not past an end", () => {
        expect(moved(["a", "b", "c"], "b", "up")).toEqual(["b", "a", "c"]);
        expect(moved(["a", "b"], "a", "up")).toBeNull();
        expect(moved(["a", "b"], "b", "down")).toBeNull();
    });
});

describe("component input", () => {
    const base = { pageId: PAGE_ID, name: "API" };

    it("takes web links only", () => {
        expect(componentInput.safeParse({ ...base, link: "https://example.com" }).success).toBe(true);
        expect(componentInput.safeParse({ ...base, link: "javascript:alert(1)" }).success).toBe(
            false
        );
    });
});

describe("the public page", () => {
    beforeEach(() => vi.clearAllMocks());

    it("leaves out hidden components and empty groups, over the page's window", async () => {
        const days = [
            { day: new Date("2026-03-10T00:00:00Z"), total: 4, up: 4 },
            // Forty days back: outside a 30-day window.
            { day: new Date("2026-01-29T00:00:00Z"), total: 4, up: 0 }
        ];
        prisma.statusPage.findFirst.mockResolvedValue({
            title: "Acme",
            description: "",
            subscribersEnabled: true,
            historyDays: 30,
            groups: [
                { id: "g1", name: "Core", collapse: "incident" },
                { id: "g2", name: "Empty", collapse: "expanded" }
            ],
            components: [
                component("c1", {
                    groupId: "g1",
                    monitors: [{ check: { lastStatus: "up", days } }]
                })
            ],
            incidents: [],
            maintenance: []
        });
        const view = await publicStatusPage("acme", now);
        const query = prisma.statusPage.findFirst.mock.calls[0]![0];
        expect(query.select.components.where).toEqual({ hidden: false });
        expect(view?.groups.map((group) => group.name)).toEqual(["Core"]);
        expect(view?.components[0]?.bars).toHaveLength(30);
        expect(view?.components[0]?.uptime).toBe(100);
    });
});

describe("reordering", () => {
    it("renumbers only the components of the same group", async () => {
        prisma.statusComponent.findUnique.mockResolvedValue({ pageId: PAGE_ID, groupId: null });
        prisma.statusComponent.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
        await moveComponent("b", "up");
        expect(prisma.statusComponent.findMany.mock.calls[0]![0].where).toEqual({
            pageId: PAGE_ID,
            groupId: null
        });
        expect(prisma.statusComponent.update.mock.calls.map((call) => call[0])).toEqual([
            { where: { id: "b" }, data: { position: 1 } },
            { where: { id: "a" }, data: { position: 2 } }
        ]);
    });
});
