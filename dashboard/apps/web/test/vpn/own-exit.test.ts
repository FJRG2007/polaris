/**
 * "This request is on the account's own Polaris VPN" is the server's answer from
 * its own node and peer records: the address is a node's own address, and this
 * same account holds a live tunnel (or proxy login) there that its VPN access
 * still allows. Each way it must say no is a case here - another account's
 * tunnel, a stale one, a Tor exit, a neighbor address, a suspended account.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const NODE_EXIT = "203.0.113.50";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MINUTE = 60_000;

const world = vi.hoisted(() => ({
    nodes: [] as { id: string; endpoint: string; exit: string; publicKey: string | null }[],
    peers: [] as { userId: string; nodeId: string; lastHandshake: Date | null; connectedAt: Date | null }[],
    logins: [] as { userId: string; nodeId: string; loginAt: Date | null }[],
    dns: new Map<string, string[]>(),
    access: { nodes: [] as string[], suspended: false, expiresAt: null as Date | null } as {
        nodes: string[];
        suspended: boolean;
        expiresAt: Date | null;
    } | null,
    failNodes: false
}));

vi.mock("node:dns/promises", () => ({
    lookup: vi.fn(async (name: string) => {
        const found = world.dns.get(name);
        if (!found) throw new Error("ENOTFOUND");
        return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        vpnNode: {
            findMany: vi.fn(async ({ where }: { where: { exit: { in: string[] } } }) => {
                if (world.failNodes) throw new Error("database down");
                return world.nodes.filter((node) => where.exit.in.includes(node.exit) && node.publicKey !== null);
            })
        },
        vpnPeer: {
            findMany: vi.fn(async ({ where }: { where: { userId: string; nodeId: { in: string[] } } }) =>
                world.peers.filter((peer) => peer.userId === where.userId && where.nodeId.in.includes(peer.nodeId))
            )
        },
        vpnProxyUsage: {
            findMany: vi.fn(async ({ where }: { where: { userId: string; nodeId: { in: string[] } } }) =>
                world.logins.filter((login) => login.userId === where.userId && where.nodeId.in.includes(login.nodeId))
            )
        },
        user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, isAdmin: false })) }
    }
}));
vi.mock("@/lib/vpn/wireguard-service", () => ({
    accessOf: vi.fn(async () =>
        world.access
            ? {
                  nodes: world.access.nodes,
                  deviceLimit: 5,
                  dataLimitGb: null,
                  expiresAt: world.access.expiresAt,
                  suspended: world.access.suspended,
                  usedBytes: 0n
              }
            : null
    )
}));

const { onOwnVpn, forgetOwnVpnAnswers } = await import("@/lib/vpn/own-exit");
const policy = await import("@/lib/vpn/own-exit-policy");

beforeEach(() => {
    forgetOwnVpnAnswers();
    world.nodes = [{ id: "n1", endpoint: NODE_EXIT, exit: "direct", publicKey: "k" }];
    world.peers = [];
    world.logins = [];
    world.dns.clear();
    world.access = { nodes: [], suspended: false, expiresAt: null };
    world.failNodes = false;
});

function livePeer(userId = "u1", nodeId = "n1") {
    world.peers.push({ userId, nodeId, lastHandshake: new Date(NOW - 2 * MINUTE), connectedAt: null });
}

describe("onOwnVpn", () => {
    it("is true on a direct node's exit with this account's live tunnel", async () => {
        livePeer();
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(true);
    });

    it("counts a tunnel an app just asked to connect, before the node's handshake is read", async () => {
        world.peers.push({ userId: "u1", nodeId: "n1", lastHandshake: new Date(NOW - 3 * 3600_000), connectedAt: new Date(NOW - MINUTE) });
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(true);
    });

    it("counts the extension's browser login for the node's proxy while it lasts", async () => {
        world.logins.push({ userId: "u1", nodeId: "n1", loginAt: new Date(NOW - 30 * MINUTE) });
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(true);
    });

    it("reads a node named by a hostname through its resolved addresses", async () => {
        world.nodes = [{ id: "n1", endpoint: "vpn.example.com", exit: "direct", publicKey: "k" }];
        world.dns.set("vpn.example.com", ["2001:db8::5", NODE_EXIT]);
        livePeer();
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(true);
    });

    it("is false for another account's tunnel on the same node", async () => {
        livePeer("u2");
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("is false for this account's tunnel on a different node", async () => {
        world.nodes.push({ id: "n2", endpoint: "203.0.113.60", exit: "direct", publicKey: "k2" });
        livePeer("u1", "n2");
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("is false once the tunnel has gone quiet", async () => {
        world.peers.push({ userId: "u1", nodeId: "n1", lastHandshake: new Date(NOW - 20 * MINUTE), connectedAt: null });
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("is false for an expired proxy login", async () => {
        world.logins.push({ userId: "u1", nodeId: "n1", loginAt: new Date(NOW - 2 * 3600_000) });
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    describe("on a Tor node", () => {
        const TOR_EXIT = "198.51.100.77";

        beforeEach(() => {
            world.nodes = [{ id: "n1", endpoint: NODE_EXIT, exit: "tor", publicKey: "k" }];
        });

        it("is true at the node's own address, where its traffic to Polaris leaves, with this account's live tunnel", async () => {
            livePeer();
            expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(true);
        });

        it("is false at the node's own address for another account's tunnel", async () => {
            livePeer("u2");
            expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
        });

        it("is never true at a Tor exit, whoever holds a tunnel", async () => {
            livePeer();
            world.logins.push({ userId: "u1", nodeId: "n1", loginAt: new Date(NOW - MINUTE) });
            expect(await onOwnVpn("u1", TOR_EXIT, NOW)).toBe(false);
        });
    });

    it("is false for a neighbor address on the node's network", async () => {
        livePeer();
        expect(await onOwnVpn("u1", "203.0.113.51", NOW)).toBe(false);
    });

    it("is false with no address at all", async () => {
        livePeer();
        expect(await onOwnVpn("u1", null, NOW)).toBe(false);
        expect(await onOwnVpn("u1", undefined, NOW)).toBe(false);
    });

    it("is false when the account's VPN access is suspended, expired or gone", async () => {
        livePeer();
        world.access = { nodes: [], suspended: true, expiresAt: null };
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
        forgetOwnVpnAnswers();
        world.access = { nodes: [], suspended: false, expiresAt: new Date(NOW - MINUTE) };
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
        forgetOwnVpnAnswers();
        world.access = null;
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("is false when the account may no longer use that node", async () => {
        livePeer();
        world.access = { nodes: ["n9"], suspended: false, expiresAt: null };
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("is false when the lookup fails, rather than widening anything", async () => {
        livePeer();
        world.failNodes = true;
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await onOwnVpn("u1", NODE_EXIT, NOW)).toBe(false);
    });

    it("reads an IPv4-mapped address as the IPv4 it carries", async () => {
        livePeer();
        expect(await onOwnVpn("u1", `::ffff:${NODE_EXIT}`, NOW)).toBe(true);
    });
});

describe("tunnelLive", () => {
    it("never handshook and never connected is not live", () => {
        expect(policy.tunnelLive({ lastHandshake: null, connectedAt: null }, NOW)).toBe(false);
    });

    it("a stamp from the future beyond clock skew is not live", () => {
        expect(policy.tunnelLive({ lastHandshake: new Date(NOW + 10 * MINUTE), connectedAt: null }, NOW)).toBe(false);
    });
});

describe("addressStep", () => {
    it("moving onto the own VPN keeps the outside address and records the exit", () => {
        expect(policy.addressStep({ recorded: "1.1.1.1", onExit: null, ip: NODE_EXIT, ownExit: true })).toEqual({
            judge: true,
            pinExcused: true,
            next: { ip: "1.1.1.1", vpnExitIp: NODE_EXIT },
            changed: true
        });
    });

    it("staying on the same exit is nothing new", () => {
        const step = policy.addressStep({ recorded: "1.1.1.1", onExit: NODE_EXIT, ip: NODE_EXIT, ownExit: true });
        expect(step).toMatchObject({ judge: false, pinExcused: true, changed: false });
    });

    it("coming back to the outside address clears the exit without judging", () => {
        const step = policy.addressStep({ recorded: "1.1.1.1", onExit: NODE_EXIT, ip: "1.1.1.1", ownExit: false });
        expect(step).toEqual({ judge: false, pinExcused: false, next: { ip: "1.1.1.1", vpnExitIp: null }, changed: true });
    });

    it("a third address while on the VPN is a move the pin still sees", () => {
        const step = policy.addressStep({ recorded: "1.1.1.1", onExit: NODE_EXIT, ip: "9.9.9.9", ownExit: false });
        expect(step).toMatchObject({ judge: true, pinExcused: false, next: { ip: "9.9.9.9", vpnExitIp: null } });
    });

    it("a node on the same line as the session is no move to the VPN", () => {
        const step = policy.addressStep({ recorded: NODE_EXIT, onExit: null, ip: NODE_EXIT, ownExit: true });
        expect(step).toEqual({ judge: false, pinExcused: false, next: { ip: NODE_EXIT, vpnExitIp: null }, changed: false });
    });

    it("a session opened on the exit adopts the first outside address, judged", () => {
        const step = policy.addressStep({ recorded: NODE_EXIT, onExit: NODE_EXIT, ip: "1.1.1.1", ownExit: false });
        expect(step).toEqual({ judge: true, pinExcused: true, next: { ip: "1.1.1.1", vpnExitIp: null }, changed: true });
    });
});
