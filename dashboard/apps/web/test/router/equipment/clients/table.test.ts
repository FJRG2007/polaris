/**
 * The IP -> MAC table built from a router's client list, joined with the host's.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/storage-whereabouts/neighbors", () => ({
    readNeighborTable: async () => new Map()
}));
vi.mock("@/lib/router/equipment/service", () => ({ storedEquipment: async () => [] }));
vi.mock("@/lib/router/equipment/clients/service", () => ({
    readClients: async () => ({ clients: [] })
}));

const { clientTable, mergeTables } = await import("@/lib/router/equipment/clients/table");

describe("clientTable", () => {
    it("lists online clients at an IPv4 address", () => {
        const table = clientTable([
            { mac: "AA:BB:CC:00:11:22", ip: "10.20.0.102", online: true },
            { mac: "AA:BB:CC:00:11:23", ip: "10.20.0.103", online: false },
            { mac: "AA:BB:CC:00:11:24", ip: null, online: true },
            { mac: "AA:BB:CC:00:11:25", ip: "fe80::1", online: true }
        ]);
        expect([...table]).toEqual([["10.20.0.102", "AA:BB:CC:00:11:22"]]);
    });
});

describe("mergeTables", () => {
    it("keeps the host's answer where both name an address, and adds the router's others", () => {
        const merged = mergeTables(
            new Map([["10.0.0.5", "HOST"]]),
            new Map([
                ["10.0.0.5", "ROUTER"],
                ["10.20.0.102", "AA:BB:CC:00:11:22"]
            ])
        );
        expect(merged.get("10.0.0.5")).toBe("HOST");
        expect(merged.get("10.20.0.102")).toBe("AA:BB:CC:00:11:22");
    });
});
