/**
 * Two VPN servers cannot be reached at the same address and port: devices would
 * all land on one machine. Adding or moving a node onto one is refused before
 * anything is written or deployed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { vpnNode } = vi.hoisted(() => ({
    vpnNode: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() }
}));

vi.mock("@polaris/db", () => ({ prisma: { vpnNode } }));

const { addNode, updateNode, WireGuardRefusal } = await import("@/lib/vpn/wireguard-service");

const NODE = {
    hostId: "00000000-0000-4000-8000-000000000001",
    name: "Edge",
    endpoint: "VPN.Example.test.",
    port: 51820,
    exit: "direct" as const
};

beforeEach(() => {
    vi.clearAllMocks();
    vpnNode.findMany.mockImplementation(
        async (query: { select: Record<string, boolean>; where?: { port?: number } }) =>
            query.select.subnetIndex
                ? [{ subnetIndex: 0 }]
                : query.where?.port === 51820
                  ? [{ endpoint: "vpn.example.test" }]
                  : []
    );
});

describe("VPN node endpoints", () => {
    it("refuses a new node at an endpoint and port another node has", async () => {
        const refused = await addNode(NODE).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(WireGuardRefusal);
        expect((refused as InstanceType<typeof WireGuardRefusal>).code).toBe("endpointTaken");
        expect(vpnNode.create).not.toHaveBeenCalled();
    });

    it("refuses moving a node onto another's endpoint, leaving itself out", async () => {
        const refused = await updateNode("node-2", NODE).catch((error: unknown) => error);
        expect((refused as InstanceType<typeof WireGuardRefusal>).code).toBe("endpointTaken");
        expect(vpnNode.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { port: 51820, id: { not: "node-2" } } })
        );
        expect(vpnNode.update).not.toHaveBeenCalled();
    });

    it("lets a node that keeps its own endpoint save, even if an older repeat exists", async () => {
        vpnNode.findUnique.mockResolvedValueOnce({ endpoint: "vpn.example.test", port: 51820 });
        vpnNode.update.mockRejectedValueOnce(new Error("saved"));
        await expect(updateNode("node-2", { ...NODE, name: "Renamed" })).rejects.toThrow("saved");
        expect(vpnNode.findMany).not.toHaveBeenCalled();
        expect(vpnNode.update).toHaveBeenCalledTimes(1);
    });
});
