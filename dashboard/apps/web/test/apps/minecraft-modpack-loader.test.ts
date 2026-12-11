/**
 * The loader a Modrinth modpack server runs, read from the manifest the image
 * writes after installing the pack. Without it the Mods tab refused a
 * TYPE=MODRINTH NeoForge server outright, as if it could not load mods at all.
 */

import { describe, expect, it } from "vitest";
import {
    ANY_LOADER,
    loaderFacets,
    packLoaderFromManifest
} from "@polaris-app/game-servers/src/lib/minecraft/modrinth";

const manifest = (dependencies: Record<string, string>) =>
    JSON.stringify({ id: "modrinth-modpack", files: [], dependencies });

describe("the loader a modpack's manifest names", () => {
    it("is the one the pack depends on, filed the way Modrinth files mods", () => {
        expect(packLoaderFromManifest(manifest({ minecraft: "1.21.1", neoforge: "21.1.77" }))).toBe(
            "neoforge"
        );
        expect(packLoaderFromManifest(manifest({ minecraft: "1.20.1", forge: "47.3.0" }))).toBe("forge");
        expect(
            packLoaderFromManifest(manifest({ minecraft: "1.21.1", "fabric-loader": "0.16.5" }))
        ).toBe("fabric");
        expect(packLoaderFromManifest(manifest({ minecraft: "1.20.1", "quilt-loader": "0.26.0" }))).toBe(
            "quilt"
        );
    });

    it("is nothing when the manifest is missing, unreadable or names no loader", () => {
        expect(packLoaderFromManifest(null)).toBeNull();
        expect(packLoaderFromManifest(undefined)).toBeNull();
        expect(packLoaderFromManifest("")).toBeNull();
        expect(packLoaderFromManifest("{not json")).toBeNull();
        expect(packLoaderFromManifest("[]")).toBeNull();
        expect(packLoaderFromManifest(manifest({ minecraft: "1.21.1" }))).toBeNull();
        expect(packLoaderFromManifest(JSON.stringify({ dependencies: "neoforge" }))).toBeNull();
    });
});

describe("the search a modpack server browses", () => {
    it("narrows to the pack's loader when it is known", () => {
        expect(loaderFacets("neoforge")).toEqual([["project_type:mod"], ["categories:neoforge"]]);
    });

    it("spans every loader's mods when it is not", () => {
        expect(loaderFacets(ANY_LOADER)).toEqual([["project_type:mod"]]);
    });
});
