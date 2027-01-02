/**
 * Telling which game is running from the list of running programs.
 *
 * What is pinned: each platform's list is read down to bare lowercased program
 * names, so one key means the same game everywhere; a game under a compatibility
 * layer on Linux is found by its Windows program; somebody's own additions win
 * over the built-in names; nothing on the built-in list is a program many
 * things share; a program started from inside an installed store game's folder
 * is that game, by its store's name, unless it is the folder's crash reporter
 * or anti-cheat, or the folder is one that holds many games; a game that shows
 * no window on Windows (left in the notification area) or a launcher, tray app
 * or crash handler is never being played; and the watcher says a game once when it starts, again only as
 * the heartbeat, once when it stops - and nothing at all when it could not look.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { KNOWN_GAMES } from "@/main/known-games";
import { EngineGames } from "@/main/game-engines";
import { onSpawnDenied, reportWorking } from "@/main/spawn-guard";
import {
    GameWatcher,
    isMinecraftCommandLine,
    isMinecraftTitle,
    MINECRAFT_JAVA_MARKERS,
    minecraftFromArgs,
    parsePsMinecraft,
    matchGame,
    matchGames,
    inMojangRuntime,
    parseCmdline,
    parseProcessList,
    parsePs,
    parseTasklist,
    playable,
    KEYS_SOURCE,
    READER_SOURCE,
    steamPrograms,
    REPEAT_MS,
    type RunningGame,
    type StoreGame,
    storeGameFolders,
    WindowsLister
} from "@/main/game-detect";

describe("reading the list of programs", () => {
    it("reads tasklist's CSV", () => {
        const text = '"System Idle Process","0","Services","0","8 K"\r\n"Hollow_Knight.exe","4120","Console","1","512,000 K"\r\n';
        expect(parseTasklist(text)).toEqual(["system idle process", "hollow_knight.exe"]);
    });

    it("reads ps, whose names on macOS are paths", () => {
        expect(parsePs("/Applications/Factorio.app/Contents/MacOS/factorio\n/usr/sbin/cfprefsd\n")).toEqual([
            "factorio",
            "cfprefsd"
        ]);
    });

    it("finds a Windows game run through a compatibility layer on Linux", () => {
        const raw = ["/usr/bin/wine64-preloader", "Z:\\games\\ELDEN RING\\Game\\eldenring.exe", ""].join("\u0000");
        expect(parseCmdline(raw)).toEqual(["wine64-preloader", "eldenring.exe"]);
        expect(parseCmdline("")).toEqual([]);
    });
});

describe("matching a game", () => {
    it("counts javaw from the Minecraft launcher's runtime folder as Minecraft, never bare java", () => {
        const root = "C:\\Users\\x\\AppData\\Roaming\\.minecraft\\runtime";
        for (const folder of ["java-runtime-alpha", "java-runtime-gamma-snapshot", "java-runtime-epsilon", "jre-legacy"]) {
            const found = matchGame([{ name: "javaw.exe", path: `${root}\\${folder}\\windows-x64\\${folder}\\bin\\javaw.exe` }]);
            expect(found?.name).toBe("Minecraft");
        }
        expect(matchGame([{ name: "javaw.exe", path: "C:\\Program Files\\Java\\jdk-21\\bin\\javaw.exe" }])).toBeNull();
        expect(matchGame([{ name: "java.exe", path: `${root}\\java-runtime-delta\\bin\\java.exe` }])?.name).not.toMatch(/runtime/);
        expect(inMojangRuntime(`${root}\\java-runtime-beta\\bin\\javaw.exe`)).toBe(true);
        expect(inMojangRuntime("/opt/java-runtime-x/bin/java")).toBe(false);
        expect(inMojangRuntime(undefined)).toBe(false);
    });

    it("names an Unreal project folder by the game", () => {
        const folders = [{ folder: "c:\\games\\fortnite", name: "FortniteGame", store: "epic:fn" }];
        const found = matchGame([{ name: "client.exe", path: "c:\\games\\fortnite\\bin\\client.exe" }], [], [], folders);
        expect(found?.name).toBe("Fortnite");
    });

    it("names every program Fortnite runs as by the game, never by the program", () => {
        const programs = [
            "FortniteClient-Win64-Shipping.exe",
            "FortniteClient-Win64-Shipping_EAC_EOS.exe",
            "FortniteClient-Win64-Shipping_EAC.exe",
            "FortniteClient-Win64-Shipping_BE.exe",
            "FortniteLauncher.exe"
        ];
        for (const program of programs) {
            const path = `C:\\Program Files\\Epic Games\\Fortnite\\FortniteGame\\Binaries\\Win64\\${program}`;
            const found = matchGame([{ name: program.toLowerCase(), path }]);
            expect(found).toEqual({ key: program.toLowerCase(), name: "Fortnite" });
        }
    });

    it("knows a game by its program, whatever the case", () => {
        expect(matchGame(["explorer.exe", "EldenRing.exe"])).toEqual({ key: "eldenring.exe", name: "Elden Ring" });
        expect(matchGame(["explorer.exe", "code.exe"])).toBeNull();
    });

    it("lets somebody's own name for a program win", () => {
        expect(
            matchGame(["eldenring.exe"], [{ executable: "EldenRing.exe", name: "The one with the dragons" }])
        ).toEqual({ key: "eldenring.exe", name: "The one with the dragons" });
        expect(matchGame(["mygame"], [{ executable: "mygame", name: "My game" }])?.name).toBe("My game");
    });

    it("never treats a program many things share as a game", () => {
        const shared = ["java", "java.exe", "javaw.exe", "python", "python.exe", "node", "node.exe", "electron"];
        for (const game of KNOWN_GAMES) {
            for (const program of game.programs) {
                expect(shared).not.toContain(program);
                expect(program).toBe(program.toLowerCase());
                expect(program).not.toMatch(/[\\/]/);
            }
        }
    });
});

describe("a game named after a folder or a runtime", () => {
    it("is never reported, from somebody's list or a store record an older build kept", () => {
        expect(matchGame(["fixture.exe"], [{ executable: "fixture.exe", name: "bin" }])).toBeNull();
        const folders = storeGameFolders([
            { name: "bin", folder: "D:\\Games\\Fixture\\bin" },
            { name: "jdk-21", folder: "C:\\Program Files\\Java\\jdk-21\\bin" }
        ]);
        expect(folders).toEqual([]);
        expect(matchGame([{ name: "java.exe", path: "C:\\Program Files\\Java\\jdk-21\\bin\\java.exe" }], [], KNOWN_GAMES, folders)).toBeNull();
    });

    it("keeps Minecraft somebody named on javaw", () => {
        expect(matchGame(["javaw.exe"], [{ executable: "javaw.exe", name: "Minecraft" }])).toEqual({ key: "javaw.exe", name: "Minecraft" });
        expect(matchGame(["Minecraft.Windows.exe"])?.name).toBe("Minecraft");
    });
});

describe("knowing a store game by its folder", () => {
    const folders = storeGameFolders([
        { name: "Hades II", folder: "D:/SteamLibrary/steamapps/common/Hades II/" },
        { name: "Satisfactory", folder: "C:\\Program Files\\Epic Games\\SatisfactoryEarlyAccess" },
        { name: "Mod kit", folder: "C:\\Program Files\\Epic Games\\SatisfactoryEarlyAccess\\ModKit" },
        { name: "Everything", folder: "C:\\Program Files" },
        { name: "A library", folder: "D:\\SteamLibrary\\steamapps\\common" },
        { name: "A drive", folder: "E:\\" },
        { name: "  ", folder: "C:\\Games\\Nameless" }
    ]);
    const at = (path: string) => ({ name: path.split("\\").at(-1)!.toLowerCase(), path });

    it("reports the store's id for a game started from its folder, and never a picture", () => {
        const stored = storeGameFolders([
            { name: "Rocket League", folder: "C:\\Program Files\\Epic Games\\rocketleague", store: "epic:fixture-namespace:fixture-item" },
            { name: "Hades II", folder: "D:\\SteamLibrary\\steamapps\\common\\Hades II", store: "steam:100" }
        ]);
        expect(matchGame([at("D:\\SteamLibrary\\steamapps\\common\\Hades II\\Ship\\Hades2.exe")], [], KNOWN_GAMES, stored)).toEqual({
            key: "hades2.exe",
            name: "Hades II",
            store: "steam:100"
        });
        // Known by name, and still the store's game because of where it runs from.
        expect(matchGame([at("C:\\Program Files\\Epic Games\\rocketleague\\Binaries\\Win64\\RocketLeague.exe")], [], KNOWN_GAMES, stored)).toEqual({
            key: "rocketleague.exe",
            name: "Rocket League",
            store: "epic:fixture-namespace:fixture-item"
        });
        // Known by name from anywhere else: no store, as before.
        expect(matchGame([at("E:\\Games\\RocketLeague.exe")], [], KNOWN_GAMES, stored)).toEqual({ key: "rocketleague.exe", name: "Rocket League" });
    });

    it("keeps only folders that hold one game, longest first", () => {
        expect(folders.map((game) => game.name)).toEqual(["Mod kit", "Satisfactory", "Hades II"]);
        expect(folders.find((game) => game.name === "Hades II")?.folder).toBe("d:\\steamlibrary\\steamapps\\common\\hades ii");
    });

    it("names a program from inside the folder the way its store does", () => {
        expect(matchGame([at("D:\\SteamLibrary\\steamapps\\common\\Hades II\\Ship\\Hades2.exe")], [], KNOWN_GAMES, folders)).toEqual({
            key: "hades2.exe",
            name: "Hades II"
        });
        expect(matchGame([at("C:\\Program Files\\Epic Games\\SatisfactoryEarlyAccess\\ModKit\\kit.exe")], [], KNOWN_GAMES, folders)?.name).toBe("Mod kit");
    });

    it("does not take a folder that only starts with the same letters, or a program anywhere else", () => {
        expect(matchGame([at("D:\\SteamLibrary\\steamapps\\common\\Hades II Demo\\Hades2.exe")], [], KNOWN_GAMES, folders)).toBeNull();
        expect(matchGame([at("C:\\Program Files\\Notepad++\\notepad++.exe")], [], KNOWN_GAMES, folders)).toBeNull();
        expect(matchGame(["hades2.exe"], [], KNOWN_GAMES, folders)).toBeNull();
    });

    it("never calls a crash reporter or anti-cheat left running in the folder the game", () => {
        for (const helper of ["UnityCrashHandler64.exe", "CrashReportClient.exe", "EasyAntiCheat.exe", "BEService.exe", "unins000.exe"]) {
            expect(matchGame([at(`D:\\SteamLibrary\\steamapps\\common\\Hades II\\${helper}`)], [], KNOWN_GAMES, folders)).toBeNull();
        }
    });

    it("lets somebody's own name and the built-in list come first", () => {
        const fortnite = at("C:\\Program Files\\Epic Games\\SatisfactoryEarlyAccess\\FortniteClient-Win64-Shipping.exe");
        expect(matchGame([fortnite], [], KNOWN_GAMES, folders)?.name).toBe("Fortnite");
        expect(matchGame([fortnite], [{ executable: "fortniteclient-win64-shipping.exe", name: "Mine" }], KNOWN_GAMES, folders)?.name).toBe("Mine");
    });
});

describe("playing, not only running", () => {
    const roblox = "C:\\Users\\someone\\AppData\\Local\\Roblox\\Versions\\version-0123456789abcdef";
    const player = { name: "robloxplayerbeta.exe", path: `${roblox}\\RobloxPlayerBeta.exe` };
    const crash = { name: "robloxcrashhandler.exe", path: `${roblox}\\RobloxCrashHandler.exe` };

    it("does not call Roblox played while it only sits in the notification area", () => {
        // Roblox closed to the tray (or its player lingering after the window closed): running, no window shown.
        expect(matchGame(playable([{ ...player, windowed: false }, { ...crash, windowed: false }, { name: "explorer.exe", windowed: true }]))).toBeNull();
        expect(matchGame(playable([{ ...player, windowed: true }, { ...crash, windowed: false }]))).toEqual({ key: "robloxplayerbeta.exe", name: "Roblox" });
    });

    it("holds every game to it, its own additions and store games alike", () => {
        const folders = storeGameFolders([{ name: "Hades II", folder: "D:\\Games\\Hades II", store: "epic:hades" }]);
        const hades = { name: "hades2.exe", path: "D:\\Games\\Hades II\\Hades2.exe" };
        expect(matchGame(playable([{ name: "eldenring.exe", windowed: false }]))).toBeNull();
        expect(matchGame(playable([{ name: "mygame.exe", windowed: false }]), [{ executable: "mygame.exe", name: "My Game" }])).toBeNull();
        expect(matchGame(playable([{ ...hades, windowed: false }]), [], KNOWN_GAMES, folders)).toBeNull();
        expect(matchGame(playable([{ ...hades, windowed: true }]), [], KNOWN_GAMES, folders)).toEqual({ key: "hades2.exe", name: "Hades II", store: "epic:hades" });
    });

    it("never counts a launcher, tray app or crash handler, window or not", () => {
        const launchers = ["RobloxPlayerLauncher.exe", "RobloxCrashHandler.exe", "Bloxstrap.exe", "steam.exe", "EpicGamesLauncher.exe", "GalaxyClient.exe", "Battle.net.exe", "UbisoftConnect.exe"];
        expect(playable(launchers.map((name) => ({ name: name.toLowerCase(), windowed: true })))).toEqual([]);
        // Not even when somebody added one as a game.
        expect(matchGame(playable([{ name: "steam.exe", windowed: true }]), [{ executable: "steam.exe", name: "Steam" }])).toBeNull();
    });

    it("counts a program as before where windows could not be read, and a Store app whose window its frame host owns", () => {
        // macOS, Linux, or a shell that only gave names: nothing says it has no window.
        expect(matchGame(playable([{ name: "robloxplayerbeta.exe" }]))).toEqual({ key: "robloxplayerbeta.exe", name: "Roblox" });
        const store = { name: "minecraft.windows.exe", path: "C:\\Program Files\\WindowsApps\\Microsoft.MinecraftUWP_1.21.0.0_x64__8wekyb3d8bbwe\\Minecraft.Windows.exe", windowed: false };
        expect(playable([store])).toEqual([store]);
    });

    it("says the game stops when its window goes to the tray, and starts again when it comes back", async () => {
        const looks = [[{ ...player, windowed: true }], [{ ...player, windowed: false }], [{ ...player, windowed: true }]];
        const said: (string | null)[] = [];
        let index = 0;
        const watch = new GameWatcher((game) => said.push(game?.name ?? null), async () => looks[index++]!);
        for (let look = 0; look < looks.length; look++) await watch.check(look * 15_000);
        expect(said).toEqual(["Roblox", null, "Roblox"]);
    });
});

describe("watching for a game", () => {
    function watcher(lists: (readonly (string | { name: string; path?: string; })[] | Error)[], games?: () => readonly StoreGame[]) {
        const said: (RunningGame | null)[] = [];
        let index = 0;
        let looks = 0;
        const watch = new GameWatcher(
            (game) => said.push(game),
            async () => {
                looks += 1;
                const next = lists[Math.min(index++, lists.length - 1)]!;
                if (next instanceof Error) throw next;
                return next;
            },
            games
        );
        return { watch, said, looks: () => looks };
    }

    it("says when a game or a full-screen window comes to the front and when it leaves, only on a change", async () => {
        const own = "C:\\Program Files\\Polaris\\Polaris.exe";
        const lists = [
            [{ name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe" }, { name: "code.exe", foreground: "window" as const }],
            [{ name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe", foreground: "window" as const }],
            [{ name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe", foreground: "fullscreen" as const }],
            [{ name: "vlc.exe", path: "C:\\Programs\\vlc.exe", foreground: "fullscreen" as const }],
            [{ name: "polaris.exe", path: own, foreground: "fullscreen" as const }],
            ["celeste.exe"]
        ];
        let index = 0;
        const watch = new GameWatcher(() => undefined, async () => lists[Math.min(index++, lists.length - 1)]!, () => [], own);
        const fronts: boolean[] = [];
        watch.onForeground((busy) => fronts.push(busy));
        for (let look = 0; look < lists.length; look++) await watch.check(look * 15_000);
        // Behind code, in front, still in front full screen, a full-screen video, Polaris itself full screen, no window known.
        expect(fronts).toEqual([true, false]);
        expect(watch.gameInFront()).toBe(false);
        index = 1;
        await watch.check(100_000);
        expect(fronts).toEqual([true, false, true]);
        const video = new GameWatcher(() => undefined, async () => lists[3]!, () => [], own);
        video.onForeground((busy) => fronts.push(busy));
        await video.check(0);
        expect(fronts.at(-1)).toBe(true);
    });

    it("knows a store game from the listing it is handed, with one process read per look", async () => {
        let listing: readonly StoreGame[] = [];
        const asked = vi.fn(() => listing);
        const path = "C:\\Games\\Hades II\\Hades2.exe";
        const { watch, said, looks } = watcher([[{ name: "hades2.exe", path }]], asked);
        await watch.check(0);
        listing = [{ name: "Hades II", folder: "C:\\Games\\Hades II" }];
        await watch.check(15_000);
        await watch.check(30_000);
        expect(said.map((game) => game?.name ?? null)).toEqual([null, "Hades II"]);
        expect(said[1]?.key).toBe("hades2.exe");
        expect(looks()).toBe(3);
        expect(asked).toHaveBeenCalledTimes(3);
    });

    it("names every program of a game that starts another one, so a mixer finds the one with the sound (BUG-0570)", async () => {
        const folder = "C:\\Games\\PAYDAY3";
        const launcher = { name: "PAYDAY3.exe", path: `${folder}\\PAYDAY3.exe` };
        const game = { name: "PAYDAY3-Win64-Shipping.exe", path: `${folder}\\PAYDAY3\\Binaries\\Win64\\PAYDAY3-Win64-Shipping.exe` };
        const { watch, said } = watcher([[launcher, game], ["explorer.exe"]], () => [{ name: "PAYDAY 3", folder }]);
        await watch.check(0);
        // One game to everybody else, both programs to the plugins.
        expect(said.map((entry) => entry?.name)).toEqual(["PAYDAY 3"]);
        expect(said[0]?.also).toBeUndefined();
        expect(watch.runningPrograms()).toEqual(["payday3.exe", "payday3-win64-shipping.exe"]);
        await watch.check(15_000);
        expect(watch.runningPrograms()).toEqual([]);
    });

    it("knows a game no store or list has by its engine, and asks for the stores to be read again", async () => {
        const files: Record<string, string[]> = {
            "D:\\Mine\\Starhollow": ["Starhollow.exe", "UnityPlayer.dll", "Starhollow_Data"],
            "C:\\Program Files\\Editor": ["editor.exe", "resources"]
        };
        const lists = [
            [{ name: "editor.exe", path: "C:\\Program Files\\Editor\\editor.exe", windowed: true }],
            [{ name: "Starhollow.exe", path: "D:\\Mine\\Starhollow\\Starhollow.exe", windowed: true }],
            [{ name: "Riftward-Win64-Shipping.exe", path: "D:\\Mine\\Riftward\\Binaries\\Win64\\Riftward-Win64-Shipping.exe", windowed: true }],
            [{ name: "Starhollow.exe", path: "D:\\Mine\\Starhollow\\Starhollow.exe", windowed: false }]
        ];
        const said: (RunningGame | null)[] = [];
        const ask = vi.fn();
        const read = vi.fn(async (folder: string) => files[folder] ?? []);
        const watch = new GameWatcher((game) => said.push(game), async () => lists.shift()!, () => [], undefined, ask, new EngineGames(read));
        await watch.check(0);
        expect(ask).not.toHaveBeenCalled();
        await watch.check(15_000);
        await watch.check(30_000);
        expect(ask).toHaveBeenCalledTimes(2);
        expect(watch.runningPrograms()).toEqual(["riftward-win64-shipping.exe"]);
        await watch.check(45_000);
        expect(said.map((entry) => entry?.name ?? null)).toEqual([null, "Starhollow", "Riftward", null]);
        // Each folder once, however many looks: the Unreal one is known by its name alone.
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("keeps the store's name for a game the stores do list, and names its programs without a window", async () => {
        const folder = "D:\\SteamLibrary\\steamapps\\common\\FixtureQuest";
        const ask = vi.fn();
        const said: (RunningGame | null)[] = [];
        const watch = new GameWatcher((game) => said.push(game), async () => [
            { name: "quest.exe", path: `${folder}\\quest.exe`, windowed: true },
            { name: "questaudio.exe", path: `${folder}\\questaudio.exe`, windowed: false },
            { name: "crashpad_handler.exe", path: `${folder}\\crashpad_handler.exe`, windowed: false }
        ], () => [{ name: "Fixture Quest", folder, store: "steam:1" }], undefined, ask, new EngineGames(async () => []));
        await watch.check(0);
        expect(said[0]).toMatchObject({ key: "quest.exe", name: "Fixture Quest", store: "steam:1" });
        expect(watch.runningPrograms()).toEqual(["quest.exe", "questaudio.exe"]);
        expect(ask).not.toHaveBeenCalled();
    });

    it("knows any Steam game on macOS and Linux by its library folder, never Steam's own tools", async () => {
        const seen = steamPrograms([
            "/home/a/.steam/steam/steamapps/common/Fixture Quest/quest.x86_64",
            "Z:\\home\\a\\.steam\\steam\\steamapps\\common\\Riftward\\rift.exe",
            "/home/a/.steam/steam/steamapps/common/Proton 9.0/proton",
            "/usr/bin/bash"
        ]);
        const { watch, said } = watcher([seen]);
        await watch.check(0);
        expect(said[0]).toMatchObject({ key: "quest.x86_64", name: "Fixture Quest", also: [{ key: "rift.exe", name: "Riftward" }] });
    });

    it("says the game once when it starts, again only as a heartbeat, and once when it stops", async () => {
        const { watch, said } = watcher([["a.exe"], ["celeste.exe"], ["celeste.exe"], ["celeste.exe"], ["a.exe"]]);
        await watch.check(0);
        await watch.check(15_000);
        await watch.check(30_000);
        await watch.check(15_000 + REPEAT_MS);
        await watch.check(15_000 + REPEAT_MS + 15_000);
        expect(said.map((game) => game?.name ?? null)).toEqual([null, "Celeste", "Celeste", null]);
        expect(said[1]?.startedAt).toBe(new Date(15_000).toISOString());
    });

    it("recognizes a game added while it is already running at once", async () => {
        const { watch, said } = watcher([["mygame.exe"]]);
        watch.start();
        await new Promise((resolve) => setTimeout(resolve, 10));
        watch.setCustomGames([{ executable: "mygame.exe", name: "My game" }]);
        await new Promise((resolve) => setTimeout(resolve, 10));
        watch.stop();
        expect(said.map((game) => game?.name ?? null)).toEqual([null, "My game"]);
    });

    it("changes nothing when it could not look", async () => {
        const { watch, said } = watcher([["celeste.exe"], new Error("no tasklist"), ["celeste.exe"]]);
        await watch.check(0);
        await watch.check(15_000);
        await watch.check(30_000);
        expect(said.map((game) => game?.name ?? null)).toEqual(["Celeste"]);
    });
});

/** A stand-in PowerShell: answers each list command with `names` (lines as
 *  the reader prints them), or stays silent, or exits, or never stops
 *  printing, as the test says. */
function fakeShell(behavior: { names?: string[]; silent?: boolean; exitOnAsk?: boolean; flood?: boolean; }) {
    const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
        exitCode: number | null;
        killed: boolean;
        kill: () => boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        child.exitCode = 1;
        child.emit("exit", 1);
        return true;
    };
    const asked: string[] = [];
    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (line: string) => {
        asked.push(line);
        const end = /'(<<[^']+>>)'/.exec(line)?.[1];
        if (!end) return;
        if (behavior.exitOnAsk) {
            child.exitCode = 1;
            child.emit("exit", 1);
            return;
        }
        if (behavior.silent) return;
        if (behavior.flood) {
            const line = `${"x".repeat(1023)}\n`;
            for (let at = 0; at < 4200; at++) child.stdout.write(line);
            return;
        }
        // Split across chunks, the way a pipe can hand it over.
        const text = `${(behavior.names ?? []).join("\r\n")}\r\n${end}\r\n`;
        const half = Math.floor(text.length / 2);
        child.stdout.write(text.slice(0, half));
        setTimeout(() => child.stdout.write(text.slice(half)), 0);
    });
    return { child: child as unknown as ChildProcessWithoutNullStreams, asked };
}

describe("listing programs on Windows", () => {
    it("reads each program's name and the file it was started from", () => {
        const text = "Hollow_Knight\tD:\\Games\\Hollow Knight\\hollow_knight.exe\r\nexplorer\t\r\n\r\n  steam  \r\nodd\trelative\\odd.exe\r\nSystem\t\r\n";
        expect(parseProcessList(text)).toEqual([
            { name: "hollow_knight.exe", path: "D:\\Games\\Hollow Knight\\hollow_knight.exe" },
            { name: "explorer.exe" },
            { name: "steam.exe" },
            { name: "odd.exe" },
            { name: "system.exe" }
        ]);
    });

    it("reads which program is in front, and whether it covers its screen", () => {
        const text = "Celeste\tC:\\Games\\Celeste\\Celeste.exe\tF\r\nexplorer\t\r\nsecret\t\tf\r\n";
        expect(parseProcessList(text)).toEqual([
            { name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe", foreground: "fullscreen" },
            { name: "explorer.exe" },
            { name: "secret.exe", foreground: "window" }
        ]);
    });

    it("reads whether each program shows a window, and says nothing where that was not read", () => {
        const text = "RobloxPlayerBeta\tC:\\Roblox\\RobloxPlayerBeta.exe\t\tn\r\nCeleste\tC:\\Games\\Celeste\\Celeste.exe\tF\tw\r\nexplorer\t\t\tw\r\nold\tC:\\old.exe\t\r\n";
        expect(parseProcessList(text)).toEqual([
            { name: "robloxplayerbeta.exe", path: "C:\\Roblox\\RobloxPlayerBeta.exe", windowed: false },
            { name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe", foreground: "fullscreen", windowed: true },
            { name: "explorer.exe", windowed: true },
            { name: "old.exe", path: "C:\\old.exe" }
        ]);
    });

    it("keeps a bounded list, and drops a path too long to be real", () => {
        expect(parseProcessList("a\n".repeat(6000))).toHaveLength(5000);
        expect(parseProcessList(`game\tC:\\${"x".repeat(1100)}.exe`)).toEqual([{ name: "game.exe" }]);
    });

    it("compiles its reader once per shell, from a source that fits in one quoted line", async () => {
        expect(READER_SOURCE).not.toMatch(/['\r\n]/);
        // What the window check reads: visible, unowned, not a tool window, not cloaked by its own app, and the process tree.
        expect(READER_SOURCE).toContain("IsWindowVisible(w)&&GetWindow(w,4)==IntPtr.Zero&&(GetWindowLong(w,-20)&0x80)==0");
        expect(READER_SOURCE).toContain("CreateToolhelp32Snapshot(2,0)");
        const shell = fakeShell({ names: ["Celeste\tC:\\Games\\Celeste\\Celeste.exe"] });
        const lister = new WindowsLister(() => shell.child, async () => []);
        expect(await lister.list()).toEqual([{ name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe" }]);
        await lister.list();
        // Each reader once: the process list, the profiles' glance (microphone and app in front), the custom actions' hotkeys and the media sessions.
        expect(shell.asked.filter((line) => line.includes("Add-Type"))).toHaveLength(4);
        expect(shell.asked.filter((line) => line.includes("Add-Type -AssemblyName System.Runtime.WindowsRuntime"))).toHaveLength(1);
        expect(shell.asked.filter((line) => line.includes("Add-Type") && line.includes("class PolarisKeys"))).toHaveLength(1);
        expect(shell.asked.filter((line) => line.includes("Add-Type") && line.includes("class PolarisProcessList"))).toHaveLength(1);
        expect(shell.asked.filter((line) => line.includes("Add-Type") && line.includes("class PolarisGlance"))).toHaveLength(1);
        expect(shell.asked.filter((line) => line.includes("PolarisProcessList]::Read()"))).toHaveLength(2);
    });

    it("presses a hotkey as key codes only, and refuses anything else without asking the shell", async () => {
        expect(KEYS_SOURCE).not.toMatch(/['\r\n]/);
        const shell = fakeShell({ names: ["sent"] });
        const lister = new WindowsLister(() => shell.child, async () => []);
        expect(await lister.sendKeys([0x11, 0x4d])).toBe(true);
        expect(shell.asked.some((line) => line.includes("[PolarisKeys]::Send('17,77')"))).toBe(true);
        const before = shell.asked.length;
        expect(await lister.sendKeys([])).toBe(false);
        expect(await lister.sendKeys([0x11, 300])).toBe(false);
        expect(await lister.sendKeys([1.5])).toBe(false);
        expect(shell.asked.length).toBe(before);
    });

    it("gives up on a list too long to be real and asks tasklist instead", async () => {
        const shell = fakeShell({ flood: true });
        const lister = new WindowsLister(() => shell.child, async () => ["from-tasklist.exe"]);
        expect(await lister.list()).toEqual([{ name: "from-tasklist.exe" }]);
        expect(shell.child.killed).toBe(true);
    });

    it("rejects instead of asking tasklist when a frequent look says so", async () => {
        const shell = fakeShell({ flood: true });
        const fallback = vi.fn(async () => ["from-tasklist.exe"]);
        const lister = new WindowsLister(() => shell.child, fallback);
        await expect(lister.list(false)).rejects.toThrow();
        expect(fallback).not.toHaveBeenCalled();
        expect(shell.child.killed).toBe(true);
    });

    // BUG-0398: Windows refused every start for an hour; the shell is started
    // once more with a fresh environment, and a second refusal is said on screen.
    it("starts a refused shell once more with a fresh environment", async () => {
        const denied = fakeShell({ silent: true });
        const shell = fakeShell({ names: ["Celeste\tC:\\Games\\Celeste\\Celeste.exe"] });
        const start = vi.fn((fresh: boolean) => {
            if (fresh) return shell.child as unknown as ChildProcessWithoutNullStreams;
            setImmediate(() => denied.child.emit("error", Object.assign(new Error("spawn EPERM"), { code: "EPERM" })));
            return denied.child as unknown as ChildProcessWithoutNullStreams;
        });
        const heard = vi.fn();
        const stop = onSpawnDenied(heard);
        const lister = new WindowsLister(start, async () => []);
        expect(await lister.list(false)).toEqual([{ name: "celeste.exe", path: "C:\\Games\\Celeste\\Celeste.exe" }]);
        expect(start.mock.calls.map(([fresh]) => fresh)).toEqual([false, true]);
        expect(heard).not.toHaveBeenCalled();
        stop();
    });

    it("says once that detection is paused when the fresh start is refused too, and not again until it works", async () => {
        const refused = () => {
            const shell = fakeShell({ silent: true });
            setImmediate(() => shell.child.emit("error", Object.assign(new Error("spawn EPERM"), { code: "EPERM" })));
            return shell.child as unknown as ChildProcessWithoutNullStreams;
        };
        const heard = vi.fn();
        const stop = onSpawnDenied(heard);
        const lister = new WindowsLister(refused, async () => []);
        await expect(lister.glance()).rejects.toThrow(/EPERM/);
        await expect(lister.glance()).rejects.toThrow(/EPERM/);
        expect(heard).toHaveBeenCalledTimes(1);
        expect(heard).toHaveBeenCalledWith("games");
        reportWorking("games");
        stop();
    });

    it("keeps one shell open and asks it again", async () => {
        const shells: ReturnType<typeof fakeShell>[] = [];
        const lister = new WindowsLister(() => {
            const shell = fakeShell({ names: ["Celeste", "explorer"] });
            shells.push(shell);
            return shell.child;
        }, async () => ["tasklist.exe"]);
        expect(await lister.list()).toEqual([{ name: "celeste.exe" }, { name: "explorer.exe" }]);
        expect(await lister.list()).toEqual([{ name: "celeste.exe" }, { name: "explorer.exe" }]);
        expect(shells).toHaveLength(1);
        expect(matchGame(await lister.list())?.name).toBe("Celeste");
    });

    it("answers two looks asked at once with one list", async () => {
        const shell = fakeShell({ names: ["explorer"] });
        const lister = new WindowsLister(() => shell.child, async () => []);
        const [a, b] = await Promise.all([lister.list(), lister.list()]);
        expect(a).toEqual(b);
        expect(shell.asked.filter((line) => line.includes("Get-Process"))).toHaveLength(1);
    });

    it("falls back to tasklist when the shell goes away, and starts a new one next time", async () => {
        let started = 0;
        const lister = new WindowsLister(() => {
            started += 1;
            return fakeShell(started === 1 ? { exitOnAsk: true } : { names: ["explorer"] }).child;
        }, async () => ["from-tasklist.exe"]);
        expect(await lister.list()).toEqual([{ name: "from-tasklist.exe" }]);
        expect(await lister.list()).toEqual([{ name: "explorer.exe" }]);
        expect(started).toBe(2);
    });

    it("gives up on a shell that does not answer", async () => {
        vi.useFakeTimers();
        try {
            const shell = fakeShell({ silent: true });
            const lister = new WindowsLister(() => shell.child, async () => ["from-tasklist.exe"]);
            const look = lister.list();
            // A new shell is given longer, for the reader it compiles first.
            await vi.advanceTimersByTimeAsync(10_000);
            expect(shell.child.killed).toBe(false);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(await look).toEqual([{ name: "from-tasklist.exe" }]);
            expect(shell.child.killed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("Minecraft: Java Edition", () => {
    const vanilla =
        "C:\\Users\\fixture\\AppData\\Roaming\\.minecraft\\runtime\\java-runtime-delta\\bin\\javaw.exe -Xmx2G -Dminecraft.launcher.brand=minecraft-launcher -cp libs.jar net.minecraft.client.main.Main --gameDir C:\\Users\\fixture\\AppData\\Roaming\\.minecraft --assetsDir assets";

    it("knows the client by its command line, whichever launcher started it", () => {
        expect(isMinecraftCommandLine(vanilla)).toBe(true);
        expect(isMinecraftCommandLine("javaw -cp fabric.jar net.fabricmc.loader.impl.launch.knot.KnotClient")).toBe(true);
        expect(isMinecraftCommandLine("javaw -cp NewLaunch.jar org.prismlauncher.EntryPoint")).toBe(true);
        expect(isMinecraftCommandLine("javaw -cp NewLaunch.jar org.multimc.EntryPoint")).toBe(true);
        expect(isMinecraftCommandLine("java cpw.mods.bootstraplauncher.BootstrapLauncher --launchTarget forgeclient")).toBe(true);
        expect(isMinecraftCommandLine("javaw -cp lunar.jar com.moonsworth.lunar.genesis.Genesis")).toBe(true);
    });

    it("never calls another Java program, or a Minecraft server, Minecraft", () => {
        expect(isMinecraftCommandLine("javaw -jar C:\\tools\\fixture-ide.jar")).toBe(false);
        expect(isMinecraftCommandLine("java -Xmx4G -jar server.jar nogui")).toBe(false);
        expect(isMinecraftCommandLine("java -cp fabric-server.jar net.fabricmc.loader.impl.launch.knot.KnotServer nogui")).toBe(false);
        expect(isMinecraftCommandLine("java cpw.mods.bootstraplauncher.BootstrapLauncher --launchTarget forgeserver")).toBe(false);
    });

    it("knows the client by its window title", () => {
        expect(isMinecraftTitle("Minecraft 1.21.4")).toBe(true);
        expect(isMinecraftTitle("Minecraft* 1.20.1 - Multiplayer (3rd-party Server)")).toBe(true);
        expect(isMinecraftTitle("Minecraft")).toBe(true);
        expect(isMinecraftTitle("Minecraft NeoForge* 1.21.1 - Multiplayer (3rd-party Server)")).toBe(true);
        expect(isMinecraftTitle("Minecraft Fabric 1.20.4")).toBe(true);
        expect(isMinecraftTitle("Minecraft Launcher")).toBe(false);
        expect(isMinecraftTitle("Minecraft Server")).toBe(false);
        expect(isMinecraftTitle("Fixture IDE")).toBe(false);
    });

    it("reads the Windows reader's mark, with or without the window column", () => {
        const text = "javaw\tC:\\fixture\\javaw.exe\t\tw\tm\njava\t\t\t\tm\njavaw\tC:\\fixture\\javaw.exe\t\tw\n";
        expect(parseProcessList(text)).toEqual([
            { name: "javaw.exe", path: "C:\\fixture\\javaw.exe", windowed: true, minecraft: true },
            { name: "java.exe", minecraft: true },
            { name: "javaw.exe", path: "C:\\fixture\\javaw.exe", windowed: true }
        ]);
    });

    it("is reported under the Java program's own key, which is what the plugin moves to the Games knob", () => {
        expect(matchGame([{ name: "explorer.exe" }, { name: "javaw.exe", minecraft: true }])).toEqual({ key: "javaw.exe", name: "Minecraft" });
        expect(matchGame([{ name: "java", minecraft: true }])).toEqual({ key: "java", name: "Minecraft" });
        expect(matchGame(["javaw.exe", "java.exe"])).toBeNull();
        // A flag on something that is not a Java runtime is not believed.
        expect(matchGame([{ name: "fixture.exe", minecraft: true }])).toBeNull();
        // A game on the list still wins.
        expect(matchGame([{ name: "javaw.exe", minecraft: true }, "eldenring.exe"])?.name).toBe("Elden Ring");
    });

    it("reads Linux command lines and macOS ps, where a folder can have a space", () => {
        expect(minecraftFromArgs(["/usr/lib/jvm/java-21/bin/java", "-cp", "x.jar", "net.minecraft.client.main.Main"])).toEqual({ name: "java", minecraft: true });
        expect(minecraftFromArgs(["/usr/bin/java", "-jar", "server.jar", "nogui"])).toBeNull();
        expect(minecraftFromArgs(["/usr/bin/python3", "net.minecraft.client.main.Main"])).toBeNull();
        const ps = [
            "/usr/sbin/cfprefsd agent",
            "/Users/fixture/Library/Application Support/minecraft/runtime/java-runtime-delta/mac-os/bin/java -Xmx2G net.minecraft.client.main.Main --assetsDir x",
            "/usr/bin/java -jar server.jar nogui",
            ""
        ].join("\n");
        expect(parsePsMinecraft(ps)).toEqual([{ name: "java", minecraft: true }]);
    });

    it("compiles every marker into the Windows reader, which must hold no single quote", () => {
        expect(READER_SOURCE).not.toContain("'");
        for (const marker of MINECRAFT_JAVA_MARKERS) expect(READER_SOURCE).toContain(JSON.stringify(marker));
    });
});

describe("several things running at once", () => {
    const stored = storeGameFolders([
        { name: "Wallpaper Engine", folder: "D:\\SteamLibrary\\steamapps\\common\\wallpaper_engine", store: "steam:431960" },
        { name: "Data Center Tycoon", folder: "D:\\SteamLibrary\\steamapps\\common\\Data Center Tycoon", store: "steam:2000001" },
        { name: "Toolbox", folder: "D:\\SteamLibrary\\steamapps\\common\\Toolbox", store: "steam:2000009" }
    ]);
    const wallpaper = { name: "wallpaper64.exe", path: "D:\\SteamLibrary\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe", windowed: true };
    const tycoon = { name: "datacentertycoon.exe", path: "D:\\SteamLibrary\\steamapps\\common\\Data Center Tycoon\\datacentertycoon.exe", windowed: true };
    const toolbox = { name: "toolbox.exe", path: "D:\\SteamLibrary\\steamapps\\common\\Toolbox\\toolbox.exe", windowed: true };

    it("never counts a live wallpaper or the VR runtime as playable, by program or by folder", () => {
        expect(playable([wallpaper])).toEqual([]);
        expect(playable([{ name: "renamed.exe", path: "D:\\SteamLibrary\\steamapps\\common\\SteamVR\\bin\\win64\\renamed.exe", windowed: true }])).toEqual([]);
        expect(playable([tycoon])).toEqual([tycoon]);
    });

    it("finds the game beside a wallpaper that was listed first", () => {
        expect(matchGame(playable([wallpaper, tycoon]), [], KNOWN_GAMES, stored)).toEqual({
            key: "datacentertycoon.exe",
            name: "Data Center Tycoon",
            store: "steam:2000001"
        });
    });

    it("lists every game best first, the one in front first among store games", () => {
        const front = { ...tycoon, foreground: "window" as const };
        expect(matchGames([toolbox, front], [], KNOWN_GAMES, stored).map((game) => game.name)).toEqual(["Data Center Tycoon", "Toolbox"]);
        expect(matchGames([toolbox, tycoon], [], KNOWN_GAMES, stored).map((game) => game.name)).toEqual(["Toolbox", "Data Center Tycoon"]);
        expect(matchGames(["celeste.exe"], [], KNOWN_GAMES, [])).toHaveLength(1);
    });

    it("reports the others beside the first, and keeps them current while the first keeps running", async () => {
        const looks = [[toolbox], [toolbox, tycoon], [toolbox, tycoon]];
        const said: (RunningGame | null)[] = [];
        let index = 0;
        const watch = new GameWatcher((game) => said.push(game), async () => looks[index++]!, () => [
            { name: "Toolbox", folder: "D:\\SteamLibrary\\steamapps\\common\\Toolbox", store: "steam:2000009" },
            { name: "Data Center Tycoon", folder: "D:\\SteamLibrary\\steamapps\\common\\Data Center Tycoon", store: "steam:2000001" }
        ]);
        await watch.check(0);
        expect(said.at(-1)?.also).toBeUndefined();
        await watch.check(15_000);
        expect(watch.running()?.also?.map((game) => game.name)).toEqual(["Data Center Tycoon"]);
        await watch.check(REPEAT_MS + 1);
        expect(said.at(-1)?.also?.map((game) => game.name)).toEqual(["Data Center Tycoon"]);
        expect(said.at(-1)?.name).toBe("Toolbox");
    });
});
