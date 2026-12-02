/**
 * The file an app's data is downloaded as before an uninstall: read back only
 * into the same app, its tables written parents first so a row never arrives
 * before the one it points at. The SQL itself runs against Postgres only and is
 * not exercised here.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { AppDataFileSchema, importAppData, orderTables, APP_DATA_FORMAT } = await import("@/lib/apps/app-data-export");

const file = (overrides: Record<string, unknown> = {}) => ({
    format: APP_DATA_FORMAT,
    version: 1,
    app: "bakery",
    exportedAt: "2026-12-02T10:00:00.000Z",
    migrations: ["0001_orders.sql"],
    tables: { orders: [{ id: 1 }], lines: [{ id: 1, order_id: 1 }] },
    settings: { "bakery.instance": "{}" },
    ...overrides
});

describe("an app's data file", () => {
    it("reads the file an export writes", () => {
        expect(AppDataFileSchema.safeParse(file()).success).toBe(true);
    });

    it("refuses a table name that is not a plain identifier, and another format", () => {
        expect(AppDataFileSchema.safeParse(file({ tables: { 'orders"; DROP TABLE x; --': [] } })).success).toBe(false);
        expect(AppDataFileSchema.safeParse(file({ format: "something-else" })).success).toBe(false);
    });

    it("is never read into another app", async () => {
        await expect(importAppData("crm", file())).rejects.toThrow(/another app/);
    });

    it("writes parents before the tables pointing at them, and survives a cycle", () => {
        expect(orderTables(["lines", "orders", "products"], [
            { child: "lines", parent: "orders" },
            { child: "lines", parent: "products" }
        ])).toEqual(["orders", "products", "lines"]);
        expect(orderTables(["a", "b"], [
            { child: "a", parent: "b" },
            { child: "b", parent: "a" }
        ]).sort()).toEqual(["a", "b"]);
    });
});
