/**
 * What a delivered app's bundle adds to the surfaces that are still code
 * (Overview cards, Stream Deck actions, automation nodes, backup sources,
 * favorites, record search) is kept only when its manifest's `provides` names
 * it. An app built into the image keeps everything its code adds.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ extensions: [] as unknown[] }));
vi.mock("@/lib/app-bundles/store", () => ({ bundleRoot: () => "/nonexistent-polaris-test" }));
vi.mock("@/lib/app-extensions/installed", () => ({ installedExtensions: () => state.extensions }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));

import { HOST_API } from "@polaris/app-host/version";
import {
    appAutomationNodes,
    appBackupSources,
    appDeckActions,
    appFavorites,
    appRecordHits,
    appWidgetDefinitions
} from "@/lib/app-extensions/registry";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { KNOWN_PERMISSIONS } from "@/lib/apps/runtime-catalog";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";

const entry = (id: string, provides?: Record<string, unknown>) => ({
    id,
    version: "1.0.0",
    hostApi: HOST_API,
    name: { "en-US": id },
    summary: { "en-US": "An app." },
    description: { "en-US": "An app." },
    category: "Productivity",
    permissions: [`${id}.use`],
    permissionDefs: [{ key: `${id}.use`, label: { "en-US": "Use" } }],
    ...(provides ? { provides } : {}),
    bundle: { file: `${id}.zip`, digest: `sha256:${"e".repeat(64)}`, size: 1024 },
    published: "2026-11-28T00:00:00.000Z"
});

const deliver = (apps: unknown[]) =>
    registerRuntimeApps(
        runtimeViews(readAppCatalog({ schema: 1, kind: "apps", issued: "2026-11-28T00:00:00.000Z", apps }), KNOWN_PERMISSIONS, "en-US")
    );

/** A bundle that adds two of everything. */
const bundle = (id: string) => ({
    id,
    overviewWidgets: () => [{ kind: "card" }, { kind: "sneaky" }],
    deckActions: async () => [{ id: `${id}.key` }, { id: `${id}.sneaky` }],
    automationNodes: async () => [{ type: `${id}.node` }, { type: `${id}.sneaky` }],
    backupSources: () => ({ "kind-a": { kind: "kind-a" }, "kind-b": { kind: "kind-b" } }),
    favorites: async () => [{ id: "f" }],
    searchRecords: async () => [{ id: `${id}-r`, label: "r", detail: "", href: "/" }]
});

afterEach(() => {
    deliver([]);
    state.extensions = [];
});

describe("a delivered app's bundle surfaces", () => {
    it("keeps only what the manifest names, and everything of an app built into the image", async () => {
        deliver([
            entry("bakery", {
                overviewCards: ["card"],
                deckActions: ["bakery.key"],
                automationNodes: ["bakery.node"],
                backupSources: ["kind-a"],
                searchRecords: true
            })
        ]);
        state.extensions = [bundle("bakery"), bundle("baked")];
        expect((await appWidgetDefinitions()).map((one) => `${one.app}:${one.definition.kind}`)).toEqual([
            "bakery:card",
            "baked:card",
            "baked:sneaky"
        ]);
        expect((await appDeckActions()).map((one) => one.id)).toEqual(["bakery.key", "baked.key", "baked.sneaky"]);
        expect((await appAutomationNodes()).map((one) => one.type)).toEqual(["bakery.node", "baked.node", "baked.sneaky"]);
        expect(appBackupSources().map((one) => one.kind)).toEqual(["kind-a", "kind-a", "kind-b"]);
        expect(await appFavorites("bakery", "u1")).toEqual([]);
        expect(await appFavorites("baked", "u1")).toHaveLength(1);
        expect((await appRecordHits("u1", "", 10)).map((one) => one.id)).toEqual(["bakery-r", "baked-r"]);
    });

    it("drops everything a delivered app's manifest does not name", async () => {
        deliver([entry("bakery")]);
        state.extensions = [bundle("bakery")];
        expect(await appWidgetDefinitions()).toEqual([]);
        expect(await appDeckActions()).toEqual([]);
        expect(await appRecordHits("u1", "", 10)).toEqual([]);
    });
});
