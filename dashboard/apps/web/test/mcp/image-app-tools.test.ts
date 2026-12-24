/**
 * An app this image carries brings its permissions, its picker area and its MCP
 * tools from its own manifest - Hospitality, whose tables live in the core
 * schema, included (BUG-0227). Registered from the image's bundle index with no
 * published catalog, and from a published catalog too; listed and callable
 * through the MCP server only while the app is installed.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    index: null as unknown,
    installed: true,
    extensions: [] as unknown[]
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/deploy/api/surface", () => ({}));
vi.mock("@/lib/app-bundles/store", () => ({
    bundleRoot: () => "/nonexistent-polaris-test",
    bundleIndex: () => state.index
}));
vi.mock("@/lib/app-extensions/installed", () => ({ installedExtensions: () => state.extensions }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => state.installed }));

import * as core from "@polaris/core";
import { McpRefusal } from "@/lib/mcp/protocol";
import { mcpTools, scopesOf } from "@/lib/mcp/catalog";
import { mcpScopeAreas } from "@/lib/mcp/scope-areas";
import { scopeHint, scopeLabel } from "@/lib/api-key-scopes";
import { installedScopes } from "@/lib/permission-presence";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { catalogViews } from "@/lib/apps/runtime-catalog";
import { readAppCatalog } from "@/lib/apps/runtime-catalog-schema";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

const TOOLS = ["hospitality_open_orders", "hospitality_product_availability", "hospitality_sales"];
const ISSUED = "2026-12-01T00:00:00.000Z";
let entry: Record<string, unknown>;
/** The finer key each manifest tool declares, once each and in order - what a key's picker offers. */
let toolKeys: string[];

beforeAll(async () => {
    const writer = pathToFileURL(join(__dirname, "../../../../scripts/app-catalog.mjs")).href;
    const { catalogEntry } = (await import(writer)) as {
        catalogEntry: (...args: unknown[]) => Record<string, unknown>;
    };
    const pkg = readAppPackage(join(__dirname, "../../../hospitality/package.json")) as {
        polaris: { catalog: { mcpTools: { permission: string }[] } };
    };
    toolKeys = [...new Set(pkg.polaris.catalog.mcpTools.map((tool) => tool.permission))];
    entry = catalogEntry(
        pkg,
        { file: "hospitality.zip", digest: `sha256:${"a".repeat(64)}`, size: 4096 },
        "1.5",
        ISSUED
    );
});

/** Boot as the image does: its index carries the app's entry; `published` is the catalog held, if any. */
function boot(published: boolean): void {
    state.index = {
        format: 1,
        build: "",
        apps: { hospitality: { ...(entry.bundle as object), catalog: entry } }
    };
    const held = published
        ? readAppCatalog({ schema: 1, kind: "apps", issued: ISSUED, apps: [entry] })
        : null;
    registerRuntimeApps(catalogViews(held, "en-US"));
    state.extensions = [
        {
            id: "hospitality",
            mcpToolHandlers: async () => ({
                hospitality_open_orders: async () => ({ refused: "No venue is open." })
            })
        }
    ];
}

afterEach(() => {
    state.index = null;
    state.installed = true;
    state.extensions = [];
    registerRuntimeApps([]);
});

describe("an app the image carries, from its own manifest", () => {
    it.each([false, true])(
        "lists its MCP tools and its own area while installed (published catalog held: %s)",
        async (published) => {
            boot(published);
            const tools = await mcpTools();
            expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(TOOLS));
            const offered = scopesOf(tools);
            // A key's picker offers each tool's own finer key; the coarse keys still reach those tools.
            expect(offered).toEqual(expect.arrayContaining(toolKeys));
            const areas = mcpScopeAreas(offered, "Other");
            const own = areas.find((area) => area.app === "hospitality");
            expect(own).toMatchObject({ title: "Hospitality", scopes: toolKeys });
            expect(areas.find((area) => area.title === "Other")).toBeUndefined();
        }
    );

    it("runs a tool through the app's handler, behind the app's own permission", async () => {
        boot(false);
        const tool = (await mcpTools()).find((one) => one.name === "hospitality_open_orders");
        // Its own key and every broader one that grants it, so a key holding only the coarse use key still runs it.
        expect(tool?.scope).toEqual(
            core.grantingPermissions("hospitality.orders.read" as core.Permission)
        );
        expect(tool?.scope).toEqual(
            expect.arrayContaining(["hospitality.orders.read", "hospitality.use"])
        );
        const caller = { userId: "u1", isAdmin: false, scopes: ["hospitality.use"] } as never;
        await expect(tool!.run({} as never, caller)).rejects.toThrow(
            new McpRefusal("No venue is open.")
        );
    });

    it("names and explains its permissions in the manifest's words, with core listing neither", () => {
        boot(false);
        expect((core.PERMISSIONS as readonly string[]).includes("hospitality.use")).toBe(false);
        expect(core.isKnownPermission("hospitality.manage")).toBe(true);
        expect(scopeLabel("hospitality.use" as core.Permission)).toBe(
            "Take orders and use the till"
        );
        expect(scopeHint("hospitality.manage" as core.Permission)).toMatch(/menu, prices/);
        expect(core.impliedBy("hospitality.manage" as core.Permission)).toEqual([
            "hospitality.use"
        ]);
    });

    it("offers neither its tools nor its area, in a key's picker or a connection's, once uninstalled", async () => {
        boot(false);
        state.installed = false;
        const tools = await mcpTools();
        expect(tools.map((tool) => tool.name)).not.toEqual(expect.arrayContaining([TOOLS[0]]));
        expect(
            mcpScopeAreas(scopesOf(tools), "Other").some((area) => area.app === "hospitality")
        ).toBe(false);
        const offered = ["drive.read", "hospitality.use"] as core.Permission[];
        expect(await installedScopes(offered)).toEqual(["drive.read"]);
        state.installed = true;
        expect(await installedScopes(offered)).toEqual(offered);
    });
});
