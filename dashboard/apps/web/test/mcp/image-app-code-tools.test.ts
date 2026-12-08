/**
 * An app built into this image that defines its MCP tools in code (game servers,
 * places, calendar) keeps them: being in the runnable list because the image
 * carries it does not make it a delivered app whose code is skipped (BUG-0351).
 * An owner's Polar connection lists `games_console` under the games category.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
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

import { mcpTools } from "@/lib/mcp/catalog";
import { connectInProcess } from "@/lib/mcp/in-process";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { catalogViews } from "@/lib/apps/runtime-catalog";

const ISSUED = "2026-12-01T00:00:00.000Z";
let entry: Record<string, unknown>;

beforeAll(async () => {
    const writer = pathToFileURL(join(__dirname, "../../../../scripts/app-catalog.mjs")).href;
    const { catalogEntry } = (await import(writer)) as {
        catalogEntry: (...args: unknown[]) => Record<string, unknown>;
    };
    const pkg = JSON.parse(
        readFileSync(join(__dirname, "../../../game-servers/package.json"), "utf8")
    ) as unknown;
    entry = catalogEntry(
        pkg,
        { file: "game-servers.zip", digest: `sha256:${"a".repeat(64)}`, size: 4096 },
        "1.5",
        ISSUED
    );
});

/** Boot as a production image does: its bundle index carries game servers, whose tools are code. */
function boot(): void {
    state.index = {
        format: 1,
        build: "",
        apps: { "game-servers": { ...(entry.bundle as object), catalog: entry } }
    };
    registerRuntimeApps(catalogViews(null, "en-US"));
    state.extensions = [
        {
            id: "game-servers",
            mcpTools: async () => [
                {
                    name: "games_console",
                    title: "Run a console command",
                    description: "Run one command on a game server's console.",
                    input: z.object({ serverId: z.string(), command: z.string() }),
                    category: "games",
                    scope: "gameservers.manage",
                    readOnly: false,
                    destructive: true,
                    run: async () => ({ text: "ok" })
                }
            ]
        }
    ];
}

afterEach(() => {
    state.index = null;
    state.installed = true;
    state.extensions = [];
    registerRuntimeApps([]);
});

describe("an app the image carries, with its tools in code", () => {
    it("keeps its code tools in the catalog", async () => {
        boot();
        expect((await mcpTools()).map((tool) => tool.name)).toContain("games_console");
    });

    it("is listed on an owner's Polar connection, under games", async () => {
        boot();
        const owner = { userId: "owner", isAdmin: true, scopes: ["gameservers.manage"] } as never;
        const connection = connectInProcess(owner);
        expect((await connection.list()).map((tool) => tool.name)).toContain("games_console");
        const listed = await connection.call("polaris_tools", { category: "games" });
        expect(listed.kind).toBe("result");
        const groups = (
            listed as {
                structured: { categories: { category: string; tools: { name: string }[] }[] };
            }
        ).structured.categories;
        expect(
            groups.find((group) => group.category === "games")?.tools.map((tool) => tool.name)
        ).toContain("games_console");
    });
});
