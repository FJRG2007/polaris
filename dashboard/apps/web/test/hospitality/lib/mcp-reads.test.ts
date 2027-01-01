/** The MCP reads answer what the screens show: a billed check is still open, and a dish off the menu is off everywhere. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>
}));

vi.mock("@polaris-app/hospitality/src/lib/catalog-owner", async () => {
    const { serviceDb } = await import("../helpers/service-db");
    db.current = serviceDb();
    return { prisma: db.current.prisma, asCatalogOwner: async (_owner: unknown, run: () => unknown) => run(), venueCatalogOwner: async () => null };
});
vi.mock("@polaris-app/hospitality/src/lib/shelf", () => ({
    venueFilter: async () => ({}), shelfForUser: async () => null, stampOrg: () => null, venueIsOnShelf: async () => true, venueShelfWhere: () => ({})
}));
vi.mock("@polaris-app/hospitality/src/lib/mcp-import-tools", () => ({ hospitalityImportMcpTools: {} }));
vi.mock("@polaris-app/hospitality/src/lib/reports", () => ({ readReport: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));

const { hospitalityMcpTools } = await import("@polaris-app/hospitality/src/lib/mcp-tools");
const add = (model: string, row: Record<string, unknown>) => db.current!.rows(model).push(row);
const call = async (tool: string, input: Record<string, unknown>) => ((await hospitalityMcpTools[tool]!(input, { userId: "u" } as never)) as { output: Record<string, unknown> }).output;

beforeEach(() => db.current!.reset());

describe("hospitality MCP reads", () => {
    it("lists a check whose bill was asked for among the open ones", async () => {
        add("hospitalityOrder", { id: "o", venueId: "v", tableId: null, label: "Bar", covers: 2, total: 900, waiterName: "Ana", status: "billed", openedAt: new Date() });
        expect((await call("hospitality_open_orders", {})).count).toBe(1);
    });

    it("says a dish sold out on the whole menu is off, whatever a venue's price row holds", async () => {
        add("hospitalityProduct", { id: "p", name: "Soup", available: false });
        add("hospitalityPriceOverride", { venueId_productId: undefined, venueId: "v", productId: "p", available: true });
        expect((await call("hospitality_product_availability", { productId: "p", venueId: "v" })).available).toBe(false);
    });
});
