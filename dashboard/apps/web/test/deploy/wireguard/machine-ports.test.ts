/**
 * A port of a machine on an address of its own, from what an app hands over to what is
 * started on each server: where its end dials, what it leads to, and in which order the
 * ends change places when the machine moves.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0190a1b2-c3d4-7e5f-8a9b-000000000001";
const SHARE = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const NEAR = { id: "t-near", name: "near", kind: "host", hostId: "h-near", runtime: "compose", proxyNetwork: "edge", host: { address: "near.example.com" } };
const FAR = { ...NEAR, id: "t-far", name: "far", hostId: "h-far", host: { address: "far.example.com" } };
const HOME = { ...NEAR, id: "t-home", name: "home", kind: "local", hostId: null, host: null };
const targets = [NEAR, FAR, HOME] as const;

const state = vi.hoisted(() => ({
    row: null as Record<string, unknown> | null,
    can: true,
    failOn: "",
    did: [] as string[],
    configs: [] as string[]
}));

const targetOf = (id: unknown) => targets.find((one) => one.id === id) ?? null;
const whole = () => state.row && { ...state.row, publicTarget: targetOf(state.row.publicTargetId), originTarget: targetOf(state.row.originTargetId) };

vi.mock("@polaris/db", () => ({
    prisma: {
        host: {
            findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => {
                const target = targets.find((one) => one.hostId === where.id);
                return where.ownerId === OWNER && target ? { id: where.id, name: target.name, address: target.host!.address } : null;
            }
        },
        deployTarget: { findFirst: async ({ where }: { where: { id: string } }) => targetOf(where.id) },
        wireguardTunnel: { findMany: async () => [] },
        portShare: {
            count: async () => 0,
            findMany: async () => [],
            findFirst: async ({ where }: { where: { id?: string } }) => (where.id ? whole() : null),
            create: async ({ data }: { data: object }) => {
                state.row = { ...data, id: SHARE, createdAt: new Date(), lastSeenAt: new Date() };
                return { id: SHARE };
            },
            updateMany: async ({ data }: { data: object }) => void Object.assign(state.row!, data),
            deleteMany: async () => void (state.row = null)
        }
    }
}));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: OWNER }), sessionCan: async () => state.can }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async ({ action }: { action: string }) => void state.did.push(action) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/app-edge", () => ({ edgeHostnameTaken: async () => false }));
vi.mock("@/lib/domain-zones", () => ({ deployHostname: async (name: string) => ({ hostname: `${name}.apps.example.com` }) }));
vi.mock("@/lib/domain-edge", () => ({ dashboardOrigin: () => "http://dashboard:3000" }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.com" }));
vi.mock("@/lib/edge-signing-key", () => ({ edgeLoginKeys: async () => [] }));
vi.mock("@/lib/traefik-dynamic", () => ({ writeDynamicFile: async () => {} }));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateLocalTarget: async () => HOME,
    getOrCreateHostTarget: async (hostId: string) => targets.find((one) => one.hostId === hostId)
}));
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async (target: { name: string }) => ({
        composeDown: async (project: string) => void state.did.push(`down ${target.name} ${project.includes("-nat-") ? "nat" : "pub"}`),
        inspect: async () => ({}),
        dispose: async () => {}
    })
}));
vi.mock("@/lib/deploy/wireguard/tunnel-service", () => ({
    ensureEdge: async () => {},
    homeEndpointHost: async () => "198.51.100.7",
    openKey: (value: string) => value,
    sealKey: (value: string) => value,
    readEnds: async () => {},
    endGone: async () => false,
    up: async (target: { name: string }, _owner: string, spec: { end: string; config: string; hostAlias?: string }) => {
        if (state.failOn === target.name) throw new Error("unreachable");
        state.did.push(`up ${target.name} ${spec.end}`);
        if (spec.end === "nat") state.configs.push(spec.config);
    }
}));

const ports = await import("@/lib/deploy/wireguard/machine-ports");

const web = { port: 3000, protocol: "http", name: "shop", access: "public", confirmPublic: true };
const at = { hostId: "h-near", address: "10.10.0.5" };

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(state, { row: null, can: true, failOn: "", did: [], configs: [] });
});

describe("sharing a machine's port", () => {
    it("gives a web address here, whose far end leads to the machine", async () => {
        expect(await ports.openPort(at, "web-1", web)).toEqual({ id: SHARE });
        expect(state.did).toEqual(["up home public", "up near nat", "deploy.share.open"]);
        expect(state.configs[0]).toContain("Target = 10.10.0.5:3000");
        expect(state.configs[0]).toMatch(/Endpoint = 198\.51\.100\.7:\d+/);
        expect(state.row).toMatchObject({ hostname: "shop.apps.example.com", originHost: "10.10.0.5", temporary: false, originLabel: "web-1" });
    });

    it("puts any other port on the machine's own server, whose two ends meet inside it", async () => {
        await ports.openPort(at, "web-1", { ...web, protocol: "tcp", port: 22 });
        expect(state.did.slice(0, 2)).toEqual(["up near public", "up near nat"]);
        expect(state.configs[0]).toMatch(/Endpoint = wg-pub-[a-f0-9]{12}:\d+/);
        expect(state.configs[0]).toContain("Target = 10.10.0.5:22");
    });

    it("asks for the permission sharing any port does, a whole choice, and a server of one's own", async () => {
        state.can = false;
        expect(await ports.openPort(at, "web-1", web)).toHaveProperty("error");
        expect(await ports.portsOf([SHARE])).toEqual({ shares: [], statuses: {}, orgs: [] });
        state.can = true;
        expect(await ports.openPort(at, "web-1", { ...web, confirmPublic: false })).toHaveProperty("error");
        expect(await ports.openPort({ ...at, hostId: "h-other" }, "web-1", web)).toEqual({ error: "shareRefusals.noServer" });
        expect(await ports.openPort({ ...at, address: "10.0.0.5; id" }, "web-1", web)).toEqual({ error: "shareRefusals.unreachable" });
        expect(state.did).toEqual([]);
    });
});

describe("when the machine moves", () => {
    beforeEach(async () => {
        await ports.openPort(at, "web-1", web);
        Object.assign(state, { did: [], configs: [] });
    });

    it("starts the new end before the old one goes, at the same address", async () => {
        await ports.followPort(OWNER, SHARE, { hostId: "h-far", address: "10.20.0.9" });
        expect(state.did).toEqual(["up far nat", "down near nat"]);
        expect(state.configs[0]).toContain("Target = 10.20.0.9:3000");
        expect(state.row).toMatchObject({ hostname: "shop.apps.example.com", originTargetId: "t-far", originHost: "10.20.0.9" });
    });

    it("only starts it again when the address alone changed", async () => {
        await ports.followPort(OWNER, SHARE, { hostId: "h-near", address: "10.10.0.8" });
        expect(state.did).toEqual(["up near nat"]);
    });

    it("stays as it was when the new server does not answer", async () => {
        state.failOn = "far";
        await expect(ports.followPort(OWNER, SHARE, { hostId: "h-far", address: "10.20.0.9" })).rejects.toThrow();
        expect(state.did).toEqual([]);
        expect(state.row).toMatchObject({ originTargetId: "t-near", originHost: "10.10.0.5" });
    });
});

describe("closing one", () => {
    it("removes both ends, and counts one already gone as closed", async () => {
        await ports.openPort(at, "web-1", web);
        state.did = [];
        expect(await ports.closePort(OWNER, SHARE, null)).toBeNull();
        expect(state.did).toEqual(["down home pub", "down near nat", "deploy.share.stop"]);
        expect(await ports.closePort(OWNER, SHARE, null)).toBeNull();
    });
});
