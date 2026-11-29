/**
 * MCP resources and prompts an app declares in its manifest, through the
 * server's own methods (resources/list, resources/templates/list,
 * resources/read, prompts/list, prompts/get): only the app's own addresses,
 * behind its own permissions, a stranger offered nothing and told nothing.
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
    runnableIds: () => state.runnable
}));

import * as core from "@polaris/core";
import { HOST_API } from "@polaris/app-host/version";
import { handleMcpMessage } from "@/lib/mcp/protocol";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { KNOWN_PERMISSIONS } from "@/lib/apps/runtime-catalog";
import { appMcpServerFeatures } from "@/lib/app-extensions/registry";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";

const words = (en: string) => ({ "en-US": en });

const resource = (name: string, uri: string, mimeType: string, permission = "bakery.use") => ({
    name,
    uri,
    title: words(name),
    description: words(`About ${name}.`),
    mimeType,
    permission
});

const bakery = {
    id: "bakery",
    version: "1.0.0",
    hostApi: HOST_API,
    name: words("Bakery"),
    summary: words("Run a bakery."),
    description: words("Orders and ovens."),
    category: "Productivity",
    permissions: ["bakery.use"],
    permissionDefs: [{ key: "bakery.use", label: words("Take orders") }],
    mcpResources: [
        resource("bakery_ovens", "polaris-app://bakery/ovens", "application/json"),
        resource("bakery_loaf", "polaris-app://bakery/loaves/{loafId}", "text/plain"),
        // Another app's address, and another app's permission: both left out.
        resource("bakery_other", "polaris-app://deploy/x", "text/plain"),
        resource("bakery_borrow", "polaris-app://bakery/b", "text/plain", "deploy.manage")
    ],
    mcpPrompts: [
        {
            name: "bakery_name_loaf",
            title: words("Name a loaf"),
            description: words("Suggests a name."),
            permission: "bakery.use",
            arguments: [
                { name: "flour", description: words("The flour"), required: true },
                { name: "mood", description: words("A mood") }
            ],
            text: words("Name a {{flour}} loaf. Mood: {{ mood }}.")
        },
        // A hole for an argument it does not declare: left out.
        { name: "bakery_broken", title: words("x"), description: words("x"), permission: "bakery.use", text: words("{{nope}}") }
    ],
    bundle: { file: "bakery.zip", digest: `sha256:${"e".repeat(64)}`, size: 1024 },
    published: "2026-11-28T00:00:00.000Z"
};

const deliver = (apps: unknown[], locale = "en-US") =>
    registerRuntimeApps(
        runtimeViews(readAppCatalog({ schema: 1, kind: "apps", issued: "2026-11-28T00:00:00.000Z", apps }), KNOWN_PERMISSIONS, locale)
    );

const server = { name: "polaris", version: "1", instructions: "" };
const holder = { userId: "u1", isAdmin: false, scopes: ["bakery.use"] } as never;
const stranger = { userId: "u2", isAdmin: false, scopes: [] } as never;

const ask = async (method: string, params: Record<string, unknown>, caller = holder) => {
    const features = await appMcpServerFeatures();
    return (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method, params }, [], caller, server, features)) as {
        result?: Record<string, unknown>;
        error?: { code: number; message: string };
    };
};

afterEach(() => {
    deliver([]);
    state.extensions = [];
    state.runnable = [];
});

describe("a manifest's MCP resources and prompts", () => {
    it("registers only the app's own addresses, behind its own permissions", () => {
        deliver([bakery]);
        expect(core.appMcpResourceDefinitions().map((one) => one.name)).toEqual(["bakery_ovens", "bakery_loaf"]);
        expect(core.appMcpPromptDefinitions().map((one) => one.name)).toEqual(["bakery_name_loaf"]);
    });

    it("lists, reads and fills them for a holder of the permission, and offers a stranger nothing", async () => {
        deliver([bakery]);
        const handlers = {
            bakery_ovens: vi.fn(async () => ({ data: { ovens: ["left"] } })),
            bakery_loaf: vi.fn(async (values: Record<string, string>) => ({ text: `loaf ${values.loafId}` }))
        };
        state.extensions = [{ id: "bakery", mcpResourceHandlers: async () => handlers }];

        const init = await ask("initialize", { protocolVersion: "2025-06-18" });
        expect(init.result?.capabilities).toMatchObject({ resources: {}, prompts: {} });
        expect((await ask("resources/list", {})).result).toEqual({
            resources: [
                {
                    uri: "polaris-app://bakery/ovens",
                    name: "bakery_ovens",
                    title: "bakery_ovens",
                    description: "About bakery_ovens.",
                    mimeType: "application/json"
                }
            ]
        });
        expect((await ask("resources/templates/list", {})).result?.resourceTemplates).toMatchObject([
            { uriTemplate: "polaris-app://bakery/loaves/{loafId}", name: "bakery_loaf" }
        ]);
        expect((await ask("resources/read", { uri: "polaris-app://bakery/ovens" })).result).toEqual({
            contents: [{ uri: "polaris-app://bakery/ovens", mimeType: "application/json", text: '{"ovens":["left"]}' }]
        });
        const read = await ask("resources/read", { uri: "polaris-app://bakery/loaves/rye%20one" });
        expect(read.result?.contents).toEqual([
            { uri: "polaris-app://bakery/loaves/rye%20one", mimeType: "text/plain", text: "loaf rye one" }
        ]);
        expect((await ask("resources/read", { uri: "polaris-app://bakery/loaves/a/b" })).error?.code).toBe(-32002);

        const got = await ask("prompts/get", { name: "bakery_name_loaf", arguments: { flour: "spelt" } });
        expect(got.result?.messages).toEqual([{ role: "user", content: { type: "text", text: "Name a spelt loaf. Mood: ." } }]);
        expect((await ask("prompts/get", { name: "bakery_name_loaf", arguments: {} })).error?.message).toBe("flour is required");
        const extra = await ask("prompts/get", { name: "bakery_name_loaf", arguments: { flour: "a", extra: "b" } });
        expect(extra.error?.code).toBe(-32602);

        expect((await ask("resources/list", {}, stranger)).result).toEqual({ resources: [] });
        expect((await ask("prompts/list", {}, stranger)).result).toEqual({ prompts: [] });
        expect((await ask("resources/read", { uri: "polaris-app://bakery/ovens" }, stranger)).error?.code).toBe(-32002);
        expect(handlers.bakery_ovens).toHaveBeenCalledTimes(1);
    });

    it("says nothing of resources or prompts when no app declares one", async () => {
        const init = await ask("initialize", { protocolVersion: "2025-06-18" });
        expect(init.result?.capabilities).toEqual({ tools: { listChanged: false } });
        expect((await ask("resources/list", {})).error?.code).toBe(-32601);
        expect((await ask("prompts/list", {})).error?.code).toBe(-32601);
    });
});
