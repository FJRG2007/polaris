// @vitest-environment node
/**
 * The gateway's MCP tools resolve the same acting organization the
 * compatible API does (`lib/mcp/tools/gateway.ts`'s own `gatewayCaller`),
 * and refuse a key made for an organization its owner has left - the same
 * rule `lib/polar/compat/auth.ts` enforces for the HTTP routes, kept here
 * because the MCP tools build their own `CompatCaller` instead of reusing
 * `compatCaller`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ORG = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

const state = vi.hoisted(() => ({
    keyOrg: null as string | null,
    onRoster: true,
    rosterAsked: [] as string[]
}));

vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({
        use: true,
        spend: false,
        servers: false,
        web: false,
        connectors: false,
        zenStandInEveryone: false
    }),
    polarKeySources: async () => new Map()
}));
vi.mock("@/lib/polar/gateway/profiles", () => ({
    bindingForKey: async () => ({ profile: null, orgId: state.keyOrg }),
    stillOnRoster: async (userId: string, orgId: string) => {
        state.rosterAsked.push(`${userId}:${orgId}`);
        return state.onRoster;
    }
}));
vi.mock("@/lib/agents/model-keys", () => ({ INSTANCE: null, listModelKeys: async () => [] }));

const { GATEWAY_TOOLS } = await import("@/lib/mcp/tools/gateway");
const { McpRefusal } = await import("@/lib/mcp/protocol");

const healthTool = GATEWAY_TOOLS.find((tool) => tool.name === "polar_gateway_health")!;

const caller = { userId: USER, isAdmin: false, scopes: ["polar.use" as const], keyId: "key-1" };

beforeEach(() => {
    state.keyOrg = null;
    state.onRoster = true;
    state.rosterAsked = [];
});

describe("a gateway tool's caller", () => {
    it("runs for a key with no organization and asks no roster", async () => {
        await expect(healthTool.run({}, caller)).resolves.toBeDefined();
        expect(state.rosterAsked).toEqual([]);
    });

    it("runs for a key made for an organization while its maker is on the roster", async () => {
        state.keyOrg = ORG;
        await expect(healthTool.run({}, caller)).resolves.toBeDefined();
        expect(state.rosterAsked).toEqual([`${USER}:${ORG}`]);
    });

    it("is refused once the key's maker has left the organization", async () => {
        state.keyOrg = ORG;
        state.onRoster = false;
        await expect(healthTool.run({}, caller)).rejects.toThrow(McpRefusal);
        await expect(healthTool.run({}, caller)).rejects.toThrow(/no longer part of/);
    });
});
