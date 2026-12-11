/**
 * The Java a Minecraft server's container runs.
 *
 * Both ways of getting it wrong were seen on a real server: Minecraft 26.x
 * exits at startup on Java 21 ("requires running the server with Java 25"), and
 * NeoForge 1.21.4 dies on Java 25 (`Module jdk.crypto.ec not found`). `LATEST`
 * resolves to 26.x on every server software.
 */

import { describe, expect, it } from "vitest";
import {
    isModdedType,
    isModpackType,
    javaTagFor,
    minecraftImageFor,
    withoutPluginSeed,
    minecraftReleaseEnv,
    withoutOptionalSeed
} from "@polaris-app/game-servers/src/lib/minecraft/runtime";

describe("the runtime a release needs", () => {
    it("is Java 25 from 26.x, and for LATEST, snapshots and the image's default", () => {
        for (const version of [
            "26.1",
            "26.2",
            "27.0",
            "LATEST",
            "latest",
            " LATEST ",
            "",
            "SNAPSHOT",
            "26w14a"
        ]) {
            expect(javaTagFor(version), version).toBe("java25");
        }
    });

    it("is Java 21 for 1.17 to 1.21 and anything it cannot read", () => {
        for (const version of ["1.21.4", "1.20.6", "1.17", "1.17.1", "1.21.4-pre1", "21w13a", "custom"]) {
            expect(javaTagFor(version), version).toBe("java21");
        }
    });

    it("is Java 11 for 1.13 to 1.16, which refuse anything newer than 16", () => {
        for (const version of ["1.16.5", "1.16", "1.13.2"]) {
            expect(javaTagFor(version), version).toBe("java11");
        }
    });

    it("is Java 8 for 1.12 and older", () => {
        for (const version of ["1.12.2", "1.8.9", "1.7.10"]) {
            expect(javaTagFor(version), version).toBe("java8");
        }
    });
});

describe("the image a server deploys", () => {
    const managed = "itzg/minecraft-server:java21";

    it("follows the server's VERSION", () => {
        expect(minecraftImageFor(managed, { VERSION: "LATEST" })).toBe(
            "itzg/minecraft-server:java25"
        );
        expect(minecraftImageFor("itzg/minecraft-server:java25", { VERSION: "1.21.4" })).toBe(
            "itzg/minecraft-server:java21"
        );
        expect(minecraftImageFor(managed, {})).toBe("itzg/minecraft-server:java25");
        // A map pinned to 1.16.5 starts on a Java it accepts, and moves back once unpinned.
        expect(minecraftImageFor(managed, { VERSION: "1.16.5" })).toBe("itzg/minecraft-server:java11");
        expect(minecraftImageFor("itzg/minecraft-server:java11", { VERSION: "1.21.4" })).toBe(
            "itzg/minecraft-server:java21"
        );
    });

    it("leaves any other image alone, including one pinned by hand", () => {
        expect(minecraftImageFor("itzg/minecraft-server:java17", { VERSION: "LATEST" })).toBe(
            "itzg/minecraft-server:java17"
        );
        expect(
            minecraftImageFor("itzg/minecraft-server:2026.9.1-java21", { VERSION: "LATEST" })
        ).toBe("itzg/minecraft-server:2026.9.1-java21");
        expect(minecraftImageFor("nginx:1.27", { VERSION: "LATEST" })).toBe("nginx:1.27");
        expect(minecraftImageFor(undefined, { VERSION: "LATEST" })).toBeUndefined();
    });
});

describe("the settings every Minecraft Java server runs with", () => {
    it("keep RCON out of the ops' chat on any tag of the image", () => {
        for (const image of [
            "itzg/minecraft-server:java21",
            "itzg/minecraft-server:java25",
            "itzg/minecraft-server:2026.9.1-java21",
            "docker.io/itzg/minecraft-server:latest",
            "itzg/minecraft-server"
        ]) {
            expect(minecraftReleaseEnv(image), image).toEqual({ BROADCAST_RCON_TO_OPS: "false" });
        }
    });

    it("are nothing for any other image", () => {
        for (const image of ["nginx:1.27", "itzg/minecraft-bedrock-server:latest", "", undefined]) {
            expect(minecraftReleaseEnv(image), String(image)).toBeUndefined();
        }
    });
});

describe("the environment a Java 8 or 11 server gets", () => {
    it("leaves out the optional Modrinth projects its older helper cannot read", () => {
        expect(
            minecraftReleaseEnv("itzg/minecraft-server:java11", {
                MODRINTH_PROJECTS: "coreprotect?,luckperms?,worldedit"
            })
        ).toEqual({ BROADCAST_RCON_TO_OPS: "false", MODRINTH_PROJECTS: "worldedit" });
    });

    it("keeps them on the current tags", () => {
        expect(
            minecraftReleaseEnv("itzg/minecraft-server:java21", { MODRINTH_PROJECTS: "luckperms?" })
        ).toEqual({ BROADCAST_RCON_TO_OPS: "false" });
    });
});

describe("the plugin seed on a modded server", () => {
    const image = "itzg/minecraft-server:java21";
    const seed = "coreprotect?,luckperms?";

    it("is left out of the deploy on a mod loader and on a modpack", () => {
        // LuckPerms' NeoForge build kicks every player on 1.21.1; a server created
        // before the fix stops doing so on its next start.
        for (const type of ["NEOFORGE", "FABRIC", "FORGE", "QUILT", "MODRINTH", "AUTO_CURSEFORGE"])
            expect(minecraftReleaseEnv(image, { TYPE: type, MODRINTH_PROJECTS: seed })).toEqual({
                BROADCAST_RCON_TO_OPS: "false",
                MODRINTH_PROJECTS: ""
            });
    });

    it("keeps a plugin server's seed and a custom jar's list as they are", () => {
        for (const type of ["PAPER", "PURPUR", "CUSTOM", ""])
            expect(minecraftReleaseEnv(image, { TYPE: type, MODRINTH_PROJECTS: seed })).toEqual({
                BROADCAST_RCON_TO_OPS: "false"
            });
    });

    it("keeps what somebody added, and a LuckPerms somebody chose", () => {
        expect(withoutPluginSeed("coreprotect?,luckperms,jei?", "NEOFORGE")).toBe("luckperms,jei?");
        // Without CoreProtect the list is not the untouched seed.
        expect(withoutPluginSeed("luckperms?", "NEOFORGE")).toBe("luckperms?");
        expect(withoutPluginSeed(" CoreProtect? ,\nLuckPerms?\n,sodium", "fabric")).toBe("sodium");
    });

    it("still drops optional projects on the older image tags", () => {
        expect(
            minecraftReleaseEnv("itzg/minecraft-server:java8", {
                TYPE: "FORGE",
                MODRINTH_PROJECTS: "coreprotect?,luckperms?,jei?,worldedit"
            })
        ).toEqual({ BROADCAST_RCON_TO_OPS: "false", MODRINTH_PROJECTS: "worldedit" });
    });

    it("names modpack and modded types", () => {
        expect(isModpackType("modrinth")).toBe(true);
        expect(isModpackType("NEOFORGE")).toBe(false);
        expect(isModpackType("CUSTOM")).toBe(false);
        expect(isModdedType("NEOFORGE")).toBe(true);
        expect(isModdedType("FTBA")).toBe(true);
        expect(isModdedType("PAPER")).toBe(false);
    });

    it("drops only the optional seed when a server moves onto a modpack", () => {
        expect(withoutOptionalSeed("luckperms?,luckperms,jei")).toBe("luckperms,jei");
        expect(withoutOptionalSeed("jei")).toBe("jei");
    });
});
