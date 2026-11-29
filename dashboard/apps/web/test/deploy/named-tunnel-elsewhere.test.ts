/**
 * A pasted Cloudflare connector token can run a tunnel that another machine
 * already serves - a second Polaris handed the same token, or a cloudflared run by
 * hand. Starting it here too makes Cloudflare split visitors between both, so the
 * panel asks before connecting. These cover reading the token, asking Cloudflare,
 * and every case where it cannot tell (which must never block the start).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const APP = "app-1";
const ACCOUNT = "5ab4e9f0c1d2e3f4a5b6c7d8e9f0a1b2";
const TUNNEL = "6f0e3a2c-9b1d-4c7e-8a5f-2d3b4c5e6f70";

const storedToken = vi.hoisted(() => ({ value: null as string | null }));
const apiToken = vi.fn<() => Promise<string | null>>(async () => "cf-api-token");
const connectors = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        application: { findFirst: async () => ({ id: APP, target: { kind: "local" } }) },
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) =>
                where.key === `deploy.ntunnel.${APP}.token` && storedToken.value
                    ? {
                          value: JSON.stringify({
                              c: Buffer.from(storedToken.value).toString("base64"),
                              n: "",
                              k: "k"
                          })
                      }
                    : null
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "key" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: () => ({ ciphertext: Buffer.alloc(0), nonce: Buffer.alloc(0), keyId: "k" }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString("utf8")
}));
vi.mock("@polaris/deploy", () => ({ shortHash: () => "abcd1234" }));
vi.mock("@/lib/deploy-service", () => ({ connectorOrigin: async () => null }));
vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: class {} }));
vi.mock("@/lib/deploy/service-networks", () => ({ connectorNetworks: async () => [] }));
vi.mock("@/lib/tunnel-images", () => ({ CLOUDFLARED_IMAGE: "cloudflare/cloudflared" }));
vi.mock("@/lib/integrations/cloudflare-account-service", () => ({
    loadCloudflareToken: () => apiToken(),
    requireCloudflareAccount: async () => {
        throw new Error("not connected");
    }
}));
vi.mock("@/lib/integrations/cloudflare-api", () => ({
    listTunnelConnectors: (...args: unknown[]) => connectors(...args)
}));

const { tunnelOfToken, namedTunnelConnectedElsewhere } = await import(
    "@/lib/deploy/named-tunnel-service"
);

/** A connector token the way Cloudflare hands it out: base64 of `{a, t, s}`. */
function connectorToken(fields: Record<string, unknown> = { a: ACCOUNT, t: TUNNEL, s: "c2VjcmV0" }) {
    return Buffer.from(JSON.stringify(fields)).toString("base64");
}

beforeEach(() => {
    storedToken.value = null;
    apiToken.mockResolvedValue("cf-api-token");
    connectors.mockReset();
    connectors.mockResolvedValue([]);
});

describe("reading a pasted token", () => {
    it("finds the account and tunnel it runs", () => {
        expect(tunnelOfToken(`  ${connectorToken()}\n`)).toEqual({
            accountId: ACCOUNT,
            tunnelId: TUNNEL
        });
    });

    it("is null for anything that is not a connector token", () => {
        expect(tunnelOfToken("")).toBeNull();
        expect(tunnelOfToken("not-a-token")).toBeNull();
        expect(tunnelOfToken(connectorToken({ a: ACCOUNT }))).toBeNull();
        expect(tunnelOfToken(connectorToken({ a: ACCOUNT, t: "not-a-uuid" }))).toBeNull();
        expect(tunnelOfToken("e".repeat(5000))).toBeNull();
    });
});

describe("asking Cloudflare before connecting", () => {
    it("reports the connectors already serving the tunnel and where they run", async () => {
        connectors.mockResolvedValue([
            { id: "c1", originIps: ["203.0.113.7"], runAt: null },
            { id: "c2", originIps: ["203.0.113.7", "198.51.100.2"], runAt: null }
        ]);
        const found = await namedTunnelConnectedElsewhere(APP, "owner", connectorToken());
        expect(connectors).toHaveBeenCalledWith("cf-api-token", ACCOUNT, TUNNEL);
        expect(found).toEqual({ connectors: 2, origins: ["203.0.113.7", "198.51.100.2"] });
    });

    it("says nothing when no connector is up", async () => {
        expect(await namedTunnelConnectedElsewhere(APP, "owner", connectorToken())).toBeNull();
    });

    it("never warns about the token this app already runs: those connectors are its own", async () => {
        storedToken.value = connectorToken();
        connectors.mockResolvedValue([{ id: "c1", originIps: ["203.0.113.7"], runAt: null }]);
        expect(await namedTunnelConnectedElsewhere(APP, "owner", connectorToken())).toBeNull();
        expect(connectors).not.toHaveBeenCalled();
    });

    it("cannot tell without a Cloudflare token, and does not block the start", async () => {
        apiToken.mockResolvedValue(null);
        expect(await namedTunnelConnectedElsewhere(APP, "owner", connectorToken())).toBeNull();
        expect(connectors).not.toHaveBeenCalled();
    });

    it("cannot tell when Cloudflare refuses the token or is unreachable", async () => {
        connectors.mockRejectedValue(new Error("Authentication error"));
        expect(await namedTunnelConnectedElsewhere(APP, "owner", connectorToken())).toBeNull();
    });
});

describe("the connections endpoint", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        vi.stubGlobal("fetch", fetchMock);
        fetchMock.mockReset();
    });
    afterEach(() => vi.unstubAllGlobals());

    const api = () =>
        vi.importActual<typeof import("@/lib/integrations/cloudflare-api")>(
            "@/lib/integrations/cloudflare-api"
        );

    it("lists only connectors with an open connection, by origin address", async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    success: true,
                    result: [
                        {
                            id: "c1",
                            run_at: "2026-11-29T10:00:00Z",
                            conns: [
                                { origin_ip: "203.0.113.7", colo_name: "mad01" },
                                { origin_ip: "203.0.113.7", colo_name: "mad02" }
                            ]
                        },
                        { id: "c2", run_at: null, conns: [] }
                    ]
                })
            )
        );
        const { listTunnelConnectors } = await api();
        const list = await listTunnelConnectors("tok", ACCOUNT, TUNNEL);
        expect(fetchMock.mock.calls[0]?.[0]).toBe(
            `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/connections`
        );
        expect(list).toEqual([{ id: "c1", originIps: ["203.0.113.7"], runAt: "2026-11-29T10:00:00Z" }]);
    });

    it("throws on a shape it does not recognize rather than guessing", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ success: true, result: { unexpected: true } }))
        );
        const { listTunnelConnectors } = await api();
        await expect(listTunnelConnectors("tok", ACCOUNT, TUNNEL)).rejects.toThrow(
            "unexpected connector list"
        );
    });
});
