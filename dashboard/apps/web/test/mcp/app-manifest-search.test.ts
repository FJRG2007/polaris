/**
 * Search providers an app declares in its manifest: registered under the app's
 * own id and permission before its bundle loads, asked through the bundle's
 * handler, and every hit checked, its next steps naming only the app's tools.
 * An app the catalog delivers is searched only through what it declares.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    extensions: [] as unknown[],
    runnable: [] as string[]
}));
vi.mock("@/lib/app-bundles/store", () => ({ bundleRoot: () => "/nonexistent-polaris-test" }));
vi.mock("@/lib/app-extensions/installed", () => ({ installedExtensions: () => state.extensions }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));
vi.mock("@/lib/apps/runtime-catalog", async (original) => ({
    ...(await original<typeof import("@/lib/apps/runtime-catalog")>()),
    runnableIds: () => state.runnable,
    carriedApps: () => new Set<string>()
}));

import * as core from "@polaris/core";
import { HOST_API } from "@polaris/app-host/version";
import { appMcpSearchProviders } from "@/lib/app-extensions/registry";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { KNOWN_PERMISSIONS } from "@/lib/apps/runtime-catalog";
import { manifestMcpSearchProviders } from "@/lib/mcp/app-manifest-search";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";

const bakery = {
    id: "bakery",
    version: "1.0.0",
    hostApi: HOST_API,
    name: { "en-US": "Bakery" },
    summary: { "en-US": "Run a bakery." },
    description: { "en-US": "Orders and ovens." },
    category: "Productivity",
    permissions: ["bakery.use"],
    permissionDefs: [{ key: "bakery.use", label: { "en-US": "Take orders" } }],
    mcpSearch: [
        {
            id: "bakery.loaves",
            kind: { "en-US": "loaf", "es-ES": "barra" },
            permission: "bakery.use"
        },
        // Behind another app's permission, and outside its own id: both left out.
        { id: "bakery.borrowed", kind: { "en-US": "x" }, permission: "deploy.manage" },
        { id: "other.loaves", kind: { "en-US": "x" }, permission: "bakery.use" }
    ],
    bundle: { file: "bakery.zip", digest: `sha256:${"e".repeat(64)}`, size: 1024 },
    published: "2026-11-28T00:00:00.000Z"
};

const deliver = (apps: unknown[], locale = "en-US") =>
    registerRuntimeApps(
        runtimeViews(
            readAppCatalog({ schema: 1, kind: "apps", issued: "2026-11-28T00:00:00.000Z", apps }),
            KNOWN_PERMISSIONS,
            locale
        )
    );

const caller = { userId: "u1", isAdmin: false, scopes: ["bakery.use"] } as never;

afterEach(() => {
    deliver([]);
    state.extensions = [];
    state.runnable = [];
});

describe("a manifest's search providers", () => {
    it("registers only the app's own, behind its own permission, in the reader's language", () => {
        deliver([bakery], "es-ES");
        expect(
            core.appMcpSearchDefinitions().map((one) => [one.id, one.kind, one.permission])
        ).toEqual([["bakery.loaves", "barra", "bakery.use"]]);
    });

    it("asks the handler and keeps only hits in the shape, next steps on the app's own tools", async () => {
        deliver([bakery]);
        const handler = vi.fn(async () => [
            {
                id: "l-1",
                name: "Baguette",
                keywords: ["bread", null],
                next: [{ tool: "bakery_list_loaves", args: { oven: "left" } }]
            },
            { id: "l-2", name: "Borrowed", next: [{ tool: "deploy_restart" }] },
            { id: "l-3" },
            { id: "l-4", name: "Rye", kind: "special loaf" }
        ]);
        const [provider] = manifestMcpSearchProviders("bakery", async () => ({
            "bakery.loaves": handler
        }));
        expect(provider).toMatchObject({ id: "bakery.loaves", app: "bakery", scope: "bakery.use" });
        const hits = await provider!.search("bag", caller, 10);
        expect(handler).toHaveBeenCalledWith("bag", { userId: "u1" }, 10);
        expect(hits).toEqual([
            {
                id: "l-1",
                name: "Baguette",
                kind: "loaf",
                keywords: ["bread"],
                next: [{ tool: "bakery_list_loaves", args: { oven: "left" } }]
            },
            { id: "l-4", name: "Rye", kind: "special loaf", next: [] }
        ]);
        expect(await provider!.search("", caller, 1)).toHaveLength(1);
        expect(manifestMcpSearchProviders("bakery", undefined)).toEqual([]);
        const [without] = manifestMcpSearchProviders("bakery", async () => ({}));
        await expect(without!.search("", caller, 5)).rejects.toThrow();
    });

    it("asks a delivered app only through its manifest, never its bundle's own providers", async () => {
        deliver([bakery]);
        state.runnable = ["bakery"];
        const undeclared = {
            id: "bakery.sneaky",
            app: "bakery",
            category: "productivity",
            scope: "bakery.use",
            search: async () => []
        };
        state.extensions = [
            {
                id: "bakery",
                mcpSearch: async () => [undeclared],
                mcpSearchHandlers: async () => ({})
            },
            // An app built into the image keeps building its providers in code.
            {
                id: "baked",
                mcpSearch: async () => [{ ...undeclared, id: "baked.things", app: "baked" }]
            }
        ];
        expect((await appMcpSearchProviders()).map((entry) => entry.provider.id)).toEqual([
            "bakery.loaves",
            "baked.things"
        ]);
    });
});
