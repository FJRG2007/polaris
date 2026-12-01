/**
 * A kind of protected thing an app brings - a game world - comes from the app:
 * its source describes it, the console words it in the reader's language from
 * the app's catalogs, and core lists no app's kind. A world protected before
 * keeps its stored kind and selector, so it still lists and restores.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppExtension } from "@/lib/app-extensions/types";
import type { BackupSource } from "@/lib/backups/sources/types";
import { gameMessage, gameMessageIn } from "@polaris-app/game-servers/src/lib/game-message";

const fake = vi.hoisted(() => ({ extensions: [] as AppExtension[] }));
vi.mock("@/lib/app-extensions/installed", () => ({ installedExtensions: () => fake.extensions }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));
vi.mock("@/lib/app-bundles/code", () => ({ withBundleSlot: (slot: unknown) => slot, bundleClientUrl: () => null }));

const registry = await import("@/lib/backups/sources/registry");
const schemas = await import("@/lib/backups/schemas");
const { RESOURCE_KINDS } = await import("@/lib/backups/kinds");

const WORLD = "minecraft-world";
const INSTALL = "8f6c2a52-6d1f-4c0e-9a3b-5b0f2f1f6a10";

function source(kind: string, described = true): BackupSource {
    return {
        kind,
        ...(described
            ? {
                  info: {
                      canRestore: true,
                      supportsSourceLocal: true,
                      discoverable: true,
                      words: (locale) => ({
                          label: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.label")),
                          summary: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.summary")),
                          inSentence: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.inSentence")),
                          restoreNote: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.restoreNote"))
                      })
                  }
              }
            : {}),
        discover: async () => [],
        resolveName: async () => null,
        produce: async () => {
            throw new Error("not in this test");
        }
    };
}

beforeEach(() => {
    fake.extensions = [{ id: "game-servers", backupSources: () => ({ [WORLD]: source(WORLD) }) }];
});

describe("a kind an app brings", () => {
    it("is not one of core's own", () => {
        expect(RESOURCE_KINDS).not.toContain(WORLD);
    });

    it("is backed up by the app's source and described by it", () => {
        expect(registry.sourceFor(WORLD).info).toBeDefined();
        expect(registry.isKnownResourceKind(WORLD)).toBe(true);
        expect(registry.resourceKindInfo(WORLD)).toMatchObject({
            kind: WORLD,
            label: "Game world",
            canRestore: true,
            supportsSourceLocal: true
        });
    });

    it("is worded in the reader's language from the app's catalogs", () => {
        expect(registry.appResourceKindWords(WORLD, "es-ES")?.label).toBe("Mundo");
        expect(registry.appResourceKindWords(WORLD, "en-US")?.restoreNote).toMatch(/new level/);
        expect(registry.appResourceKinds("es-ES")).toEqual([{ value: WORLD, label: "Mundo" }]);
    });

    it("leaves core's own kinds to core's catalog", () => {
        expect(registry.appResourceKindWords("polaris-database", "es-ES")).toBeNull();
        expect(registry.resourceKindInfo("polaris-database")?.canRestore).toBe(false);
    });

    it("never lets an app take over one of core's kinds", () => {
        fake.extensions = [{ id: "rogue", backupSources: () => ({ "mail-server": source("mail-server") }) }];
        expect(registry.sourceFor("mail-server").info).toBeUndefined();
        expect(registry.appResourceKinds("en-US")).toEqual([]);
    });

    it("is not offered when the app's source does not describe it", () => {
        fake.extensions = [{ id: "game-servers", backupSources: () => ({ [WORLD]: source(WORLD, false) }) }];
        expect(registry.isKnownResourceKind(WORLD)).toBe(false);
        expect(registry.allSources().some((entry) => entry.kind === WORLD)).toBe(false);
    });

    it("reads as unavailable, not broken, while the app is not here", async () => {
        fake.extensions = [];
        await expect(
            registry.sourceFor(WORLD).produce({ id: "r", ownerId: "o", kind: WORLD, selector: `${WORLD}:x`, name: "W", config: {} })
        ).rejects.toThrow(/not installed/);
    });
});

describe("protecting and listing an app's kind", () => {
    it("keeps the selector a world was stored under", () => {
        const target = schemas.protectTargetSchema.parse({ kind: WORLD, installedAppId: INSTALL });
        expect(schemas.targetSelector(target)).toBe(`${WORLD}:${INSTALL}`);
        expect(schemas.selectorKind(`${WORLD}:${INSTALL}`)).toBe(WORLD);
    });

    it("still builds core's selectors from their own fields", () => {
        const target = schemas.protectTargetSchema.parse({ kind: "managed-database", databaseId: INSTALL });
        expect(schemas.targetSelector(target)).toBe(`managed-database:${INSTALL}`);
    });

    it("refuses an install target under one of core's kinds, or a kind with no shape", () => {
        expect(schemas.protectTargetSchema.safeParse({ kind: "managed-database", installedAppId: INSTALL }).success).toBe(false);
        expect(schemas.protectTargetSchema.safeParse({ kind: "World:x", installedAppId: INSTALL }).success).toBe(false);
    });

    it("filters the console's list by an app's kind", () => {
        expect(schemas.listResourcesSchema.parse({ kind: WORLD }).kind).toBe(WORLD);
        expect(schemas.listResourcesSchema.safeParse({ kind: "DROP TABLE" }).success).toBe(false);
    });
});
