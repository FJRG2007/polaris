/**
 * One game, one key and one name, whichever program it ran as or name it was
 * reported by (BUG-0386: Registered games listed Fortnite three times).
 *
 * What is pinned:
 * - every program of a listed game, and every alias of its name, is the game's
 *   first program and its listed name;
 * - an unlisted game is the one already remembered under the same name;
 * - the name somebody gave a program of their own is kept;
 * - folding remembered games keeps the newest time, and a hide on any folded key
 *   hides the merged game.
 */

import { describe, expect, it } from "vitest";
import {
    isAmbientGame,
    gameProgramsOf,
    identifyGame,
    isGameHidden,
    KNOWN_GAMES,
    mergeHiddenGames,
    mergeSeenGames
} from "../src/game-identity.js";

const FORTNITE = "fortniteclient-win64-shipping.exe";

describe("which game a report is", () => {
    it("is GTA V Enhanced by its programs and by Rockstar's short code, apart from GTA V", () => {
        for (const report of [
            { key: "gta5_enhanced_be.exe", name: "GTAV Enhanced" },
            { key: "gta5_enhanced.exe", name: "GTA5_Enhanced" },
            { key: "unlisted.exe", name: "GTAV Enhanced" }
        ])
            expect(identifyGame(report).name).toBe("Grand Theft Auto V Enhanced");
        expect(identifyGame({ key: "gta5_enhanced_be.exe", name: "x" }).key).toBe("gta5_enhanced.exe");
        expect(identifyGame({ key: "gta5.exe", name: "GTAV" }).name).toBe("Grand Theft Auto V");
    });

    it("is Fortnite for every program and name it has been reported as", () => {
        const reports = [
            { key: FORTNITE, name: "Fortnite" },
            { key: "fortniteclient-win64-shipping_eac_eos.exe", name: "FortniteGame" },
            {
                key: "fortniteclient-win64-shipping_be.exe",
                name: "fortniteclient-win64-shipping_be"
            },
            { key: "fortnitelauncher.exe", name: "FortniteGame" },
            // A program no list has, named by an old app after Epic's folder.
            { key: "fortniteclient-win64-shipping_eac_eos_new.exe", name: "FortniteGame" }
        ];
        for (const report of reports)
            expect(identifyGame(report)).toEqual({ key: FORTNITE, name: "Fortnite" });
    });

    it("keys every listed game by its first program, each program on one game only", () => {
        const owners = new Map<string, string>();
        for (const game of KNOWN_GAMES) {
            for (const program of game.programs) {
                expect(owners.get(program)).toBeUndefined();
                owners.set(program, game.name);
                expect(identifyGame({ key: program, name: program })).toEqual({
                    key: game.programs[0],
                    name: game.name
                });
            }
        }
    });

    it("is an unlisted game already remembered under the same name, else its own program", () => {
        const known = [{ key: "hades2.exe", name: "Hades II" }];
        expect(identifyGame({ key: "hades2_launcher.exe", name: "hades ii" }, known)).toEqual({
            key: "hades2.exe",
            name: "hades ii"
        });
        expect(identifyGame({ key: "tetris.exe", name: "Tetris" }, known)).toEqual({
            key: "tetris.exe",
            name: "Tetris"
        });
    });

    it("never folds two programs into one by a folder's or a runtime's name", () => {
        const known = [{ key: "one.exe", name: "bin" }];
        expect(identifyGame({ key: "two.exe", name: "bin" }, known)).toEqual({
            key: "two.exe",
            name: "bin"
        });
        expect(identifyGame({ key: "two.exe", name: "" }, [{ key: "one.exe", name: "" }]).key).toBe(
            "two.exe"
        );
        const { seen, moved } = mergeSeenGames([
            { key: "one.exe", name: "bin", seenAt: "2026-12-08T10:00:00.000Z" },
            { key: "two.exe", name: "bin", seenAt: "2026-12-07T10:00:00.000Z" }
        ]);
        expect(seen.map((entry) => entry.key)).toEqual(["one.exe", "two.exe"]);
        expect(mergeHiddenGames(["two.exe"], moved)).toEqual(["two.exe"]);
    });

    it("keeps the name somebody gave a program of their own, and the game's key", () => {
        expect(
            identifyGame(
                { key: "fortnitelauncher.exe", name: "Mine" },
                [],
                new Set(["fortnitelauncher.exe"])
            )
        ).toEqual({
            key: FORTNITE,
            name: "Mine"
        });
    });
});

describe("folding remembered games", () => {
    it("turns the three Fortnite entries into one, seen at the newest time", () => {
        const { seen, moved } = mergeSeenGames([
            { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" },
            {
                key: "fortniteclient-win64-shipping_eac_eos.exe",
                name: "FortniteGame",
                seenAt: "2026-12-08T10:00:00.000Z"
            },
            {
                key: "fortnitelauncher.exe",
                name: "FortniteGame",
                seenAt: "2026-11-30T10:00:00.000Z"
            },
            { key: "celeste.exe", name: "Celeste", seenAt: "2026-12-01T10:00:00.000Z" }
        ]);
        expect(seen).toEqual([
            { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-08T10:00:00.000Z" },
            { key: "celeste.exe", name: "Celeste", seenAt: "2026-12-01T10:00:00.000Z" }
        ]);
        expect(moved.get("fortnitelauncher.exe")).toBe(FORTNITE);
        expect(moved.get("fortniteclient-win64-shipping_eac_eos.exe")).toBe(FORTNITE);
        expect(mergeSeenGames(seen).seen).toEqual(seen);
    });

    it("keeps a merged game off when any of its entries was off", () => {
        const { moved } = mergeSeenGames([
            { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-08T10:00:00.000Z" },
            {
                key: "fortnitelauncher.exe",
                name: "FortniteGame",
                seenAt: "2026-11-30T10:00:00.000Z"
            }
        ]);
        expect(mergeHiddenGames(["fortnitelauncher.exe", "celeste.exe"], moved)).toEqual([
            FORTNITE,
            "celeste.exe"
        ]);
        // A hide on a program never seen is moved by the list alone.
        expect(mergeHiddenGames(["fortniteclient-win64-shipping_be.exe"], new Map())).toEqual([
            FORTNITE
        ]);
        expect(mergeHiddenGames([FORTNITE, "fortnitelauncher.exe"], moved)).toEqual([FORTNITE]);
    });

    it("reads a hide saved under any program of the game", () => {
        const identity = identifyGame({ key: "fortnitelauncher.exe", name: "FortniteGame" });
        expect(
            isGameHidden(
                [FORTNITE],
                { key: "fortnitelauncher.exe", name: "FortniteGame" },
                identity
            )
        ).toBe(true);
        expect(
            isGameHidden(
                ["fortniteclient-win64-shipping_be.exe"],
                { key: FORTNITE, name: "Fortnite" },
                identifyGame({ key: FORTNITE, name: "Fortnite" })
            )
        ).toBe(true);
        expect(isGameHidden(["celeste.exe"], { key: FORTNITE, name: "Fortnite" })).toBe(false);
        expect(gameProgramsOf("tetris.exe")).toEqual(["tetris.exe"]);
    });
});

describe("ambient software", () => {
    it("is Wallpaper Engine and the VR runtime, by store id, program or name", () => {
        expect(isAmbientGame({ store: "steam:431960" })).toBe(true);
        expect(isAmbientGame({ key: "Wallpaper64.exe" })).toBe(true);
        expect(isAmbientGame({ name: " SteamVR " })).toBe(true);
    });

    it("is never a game", () => {
        expect(
            isAmbientGame({
                key: "datacentertycoon.exe",
                name: "Data Center Tycoon",
                store: "steam:2000001"
            })
        ).toBe(false);
        expect(isAmbientGame({})).toBe(false);
    });
});
