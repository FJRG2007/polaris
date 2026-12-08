/**
 * Game servers follow the workspace that is open: the list shows the open
 * shelf's servers, a new server is stamped with that shelf, somebody who is not
 * a member of the open organization sees none of its servers, and servers made
 * before servers could belong to an organization stay on the personal shelf.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGameServerSchema } from "@polaris-app/game-servers/src/lib/games-schema";

const currentShelf = vi.fn(async (_userId: string) => ({ orgId: null as string | null, orgName: null }));
const orgAccess = vi.fn(
    async (_actor: unknown, _orgId: string): Promise<{ role: string | null; permissions: readonly string[] } | null> =>
        null
);
vi.mock("@/lib/workspace-host", () => ({ currentShelf, orgAccess }));

const installApp = vi.fn(async (..._args: unknown[]) => ({ installedAppId: "created", applicationId: "app" }));
vi.mock("@/lib/apps/install-service", () => ({ installApp }));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: vi.fn(async () => "https://polaris.example") }));
vi.mock("@/lib/apps/install-config", () => ({ patchInstallConfig: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/mod-token", () => ({
    modToken: () => "key",
    modTokenMatches: (token: string) => token === "key"
}));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/player-access", () => ({
    grantPlayerAccess: vi.fn(async () => undefined)
}));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/address", () => ({
    setGameHostname: vi.fn(async () => null)
}));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/polaris-mod-files", async (original) => ({
    ...(await original<typeof import("@polaris-app/game-servers/src/lib/minecraft/polaris-mod-files")>()),
    anticheatBundled: vi.fn(async () => true)
}));
vi.mock("@/lib/apps/port-registry", () => ({ availableHostPort: vi.fn(async () => 19132) }));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/blueprint-version", async (original) => ({
    ...(await original<typeof import("@polaris-app/game-servers/src/lib/minecraft/blueprint-version")>()),
    commonVersions: vi.fn(async () => [])
}));

const { openShelf, shelfWhere } = await import("@polaris-app/game-servers/src/lib/shelf");
const { createGameServer } = await import("@polaris-app/game-servers/src/lib/games-create");

const ORG = "00000000-0000-4000-8000-000000000001";
const user = { id: "member", isAdmin: false };

function server() {
    return createGameServerSchema.parse({
        game: "minecraft",
        name: "ExampleSMP",
        serverId: "local",
        ownerPlayer: "Steve",
        ownerAddress: "203.0.113.9",
        edition: "java",
        software: "PAPER",
        version: "1.21.4"
    });
}

beforeEach(() => {
    currentShelf.mockReset();
    orgAccess.mockReset();
    installApp.mockClear();
});

describe("the open shelf", () => {
    it("is the personal one when no organization is open, and anyone may add to it", async () => {
        currentShelf.mockResolvedValue({ orgId: null, orgName: null });
        expect(await openShelf(user)).toEqual({ orgId: null, canCreate: true, member: true });
        expect(orgAccess).not.toHaveBeenCalled();
    });

    it("lets a member whose role manages deployments add a server", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue({ role: "admin", permissions: ["org.read", "deploy.manage"] });
        expect(await openShelf(user)).toEqual({ orgId: ORG, canCreate: true, member: true });
    });

    it("lets a member who only reads see the servers but not add one", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue({ role: "viewer", permissions: ["org.read"] });
        expect(await openShelf(user)).toEqual({ orgId: ORG, canCreate: false, member: true });
    });

    it("refuses somebody who is no longer a member", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue(null);
        expect(await openShelf(user)).toEqual({ orgId: ORG, canCreate: false, member: false });
    });
});

describe("the list filter", () => {
    it("lists an organization's servers by organization, whoever made them", () => {
        expect(shelfWhere("member", { orgId: ORG, member: true }, ["shared"])).toEqual({ orgId: ORG });
    });

    it("lists nothing to somebody who is not a member", () => {
        expect(shelfWhere("member", { orgId: ORG, member: false }, ["shared"])).toEqual({ id: { in: [] } });
    });

    it("keeps legacy servers, with no organization, on the personal shelf", () => {
        expect(shelfWhere("member", { orgId: null })).toEqual({ OR: [{ ownerId: "member", orgId: null }] });
    });

    it("keeps servers shared one by one on the personal shelf", () => {
        expect(shelfWhere("member", { orgId: null }, ["shared"])).toEqual({
            OR: [{ ownerId: "member", orgId: null }, { id: { in: ["shared"] } }]
        });
    });
});

describe("a new server", () => {
    it("is stamped with the organization it was created on", async () => {
        await createGameServer("owner", "actor", server(), ORG);
        expect(installApp.mock.calls[0]![5]).toBe(ORG);
    });

    it("is personal when created with no organization open", async () => {
        await createGameServer("owner", "actor", server());
        expect(installApp.mock.calls[0]![5]).toBeNull();
    });
});
