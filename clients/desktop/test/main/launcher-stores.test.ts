/**
 * The launcher finds what Windows' own search misses - Store apps and the
 * games of Epic, Steam, GOG and Ubisoft - from each store's own files, and
 * launches them only through the store's fixed link or the game's own
 * executable. The file system, the registry and PowerShell are stand-ins; no
 * real store, registry key or program is read or started.
 */

import { win32 } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
const dirs = new Map<string, string[]>();
const commands = new Map<string, string>();

vi.mock("node:fs/promises", () => ({
    stat: vi.fn(async (path: string) => {
        if (files.has(path)) return { isFile: () => true, size: (files.get(path) as string).length };
        if (dirs.has(path)) return { isFile: () => false, size: 0 };
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }),
    readFile: vi.fn(async (path: string) => {
        if (!files.has(path)) throw new Error("ENOENT");
        return files.get(path);
    }),
    readdir: vi.fn(async (path: string) => {
        if (!dirs.has(path)) throw new Error("ENOENT");
        return dirs.get(path);
    })
}));
vi.mock("node:child_process", () => ({
    execFile: vi.fn((file: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) => {
        const output = commands.get([file, ...args].join(" "));
        if (output === undefined) done(new Error("not found"), "");
        else done(null, output);
    })
}));

const stores = await import("../../src/main/launcher-stores");
const { rankedMatches } = await import("../../src/shared/launcher");

const { join } = win32;
const base = "C:\\fixture";
const file = (path: string, text: string) => files.set(path, text);
const dir = (path: string, names: string[] = []) => dirs.set(path, names);
/** `reg` takes the short hive name and prints the long one. */
const long = (key: string) => key.replace(/^HKLM/, "HKEY_LOCAL_MACHINE");

beforeEach(() => {
    files.clear();
    dirs.clear();
    commands.clear();
});

describe("Store and Xbox apps", () => {
    it("lists packaged apps by their AppUserModelID and leaves desktop programs to the Start menu", async () => {
        const script = stores.PACKAGED_SCRIPT;
        commands.set(
            `powershell.exe -NoProfile -NonInteractive -Command ${script}`,
            JSON.stringify([
                { Name: "Xbox", AppID: "Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App" },
                { Name: "Notepad++", AppID: "C:\\Program Files\\Notepad++\\notepad++.exe" },
                { Name: "Bad; id", AppID: "x!y & calc" }
            ])
        );
        const apps = await stores.packagedApps();
        expect(apps).toEqual([
            {
                label: "Xbox",
                path: "packaged:Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App",
                launch: { kind: "packaged", id: "Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App" }
            }
        ]);
    });

    it("draws a packaged app with the logo its manifest names, in the variant Windows draws small", async () => {
        const location = join(base, "WindowsApps", "Microsoft.WindowsCalculator_11.2_x64__8wekyb3d8bbwe");
        commands.set(
            `powershell.exe -NoProfile -NonInteractive -Command ${stores.PACKAGED_SCRIPT}`,
            JSON.stringify({ Name: "Calculator", AppID: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", Location: location })
        );
        file(
            join(location, "AppxManifest.xml"),
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<Package><Properties><Logo>Assets\\StoreLogo.png</Logo></Properties><Applications>" +
                "<Application Id=\"App\" Executable=\"CalculatorApp.exe\"><uap:VisualElements DisplayName=\"ms-resource:AppName\" Square150x150Logo=\"Assets\\CalculatorMedTile.png\" Square44x44Logo=\"Assets\\CalculatorAppList.png\" /></Application>" +
                "</Applications></Package>"
        );
        dir(join(location, "Assets"), [
            "CalculatorAppList.scale-200.png",
            "CalculatorAppList.targetsize-16.png",
            "CalculatorAppList.targetsize-32.png",
            "CalculatorAppList.targetsize-32_altform-unplated.png",
            "CalculatorAppList.targetsize-32_altform-lightunplated.png",
            "CalculatorAppList.contrast-black_targetsize-32.png",
            "StoreLogo.scale-100.png"
        ]);
        const [calculator] = await stores.packagedApps();
        expect(calculator?.icon).toBe(join(location, "Assets", "CalculatorAppList.targetsize-32_altform-unplated.png"));
    });

    it("lists a packaged app without a logo when its package folder cannot be read", async () => {
        commands.set(
            `powershell.exe -NoProfile -NonInteractive -Command ${stores.PACKAGED_SCRIPT}`,
            JSON.stringify({ Name: "Calculator", AppID: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", Location: join(base, "Gone") })
        );
        const [calculator] = await stores.packagedApps();
        expect(calculator).toEqual({ label: "Calculator", path: "packaged:Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", launch: { kind: "packaged", id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" } });
    });

    it("reads a single app, which PowerShell prints as an object rather than a list", async () => {
        const script = stores.PACKAGED_SCRIPT;
        commands.set(`powershell.exe -NoProfile -NonInteractive -Command ${script}`, JSON.stringify({ Name: "Calculator", AppID: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }));
        expect((await stores.packagedApps()).map((app) => app.label)).toEqual(["Calculator"]);
    });
});

describe("Epic Games", () => {
    const manifests = join(base, "Epic", "EpicGamesLauncher", "Data", "Manifests");
    const fortnite = join(base, "Games", "Fortnite");

    it("lists an installed game with Epic's own launch link and its executable's icon", async () => {
        dir(fortnite);
        dir(manifests, ["A.item", "B.item", "C.item", "D.item", "notes.txt"]);
        file(join(manifests, "A.item"), JSON.stringify({
            DisplayName: "Fortnite",
            AppName: "Fortnite",
            CatalogNamespace: "fn",
            CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5",
            InstallLocation: fortnite,
            LaunchExecutable: "FortniteGame/Binaries/Win64/FortniteLauncher.exe",
            AppCategories: ["public", "games", "applications"]
        }));
        // A downloadable add-on, an install still running and one pointing out of its folder.
        file(join(manifests, "B.item"), JSON.stringify({ DisplayName: "Skin pack", AppName: "a", CatalogNamespace: "fn", CatalogItemId: "b", InstallLocation: fortnite, AppCategories: ["addons"] }));
        file(join(manifests, "C.item"), JSON.stringify({ DisplayName: "Half done", AppName: "c", CatalogNamespace: "fn", CatalogItemId: "d", InstallLocation: fortnite, bIsIncompleteInstall: true }));
        file(join(manifests, "D.item"), "{ not json");
        const [game, ...rest] = await stores.epicGames(base);
        expect(rest).toEqual([]);
        expect(game).toEqual({
            label: "Fortnite",
            path: "epic:Fortnite",
            launch: { kind: "uri", uri: "com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=launch&silent=true" },
            icon: join(fortnite, "FortniteGame/Binaries/Win64/FortniteLauncher.exe"),
            folder: fortnite,
            store: "epic:fn:4fe75bbc5a674f4f9b356b5c90567da5"
        });
        expect(stores.isVettedLaunchUri((game as { launch: { uri: string; }; }).launch.uri)).toBe(true);
    });

    it("refuses ids that would change the link, and an executable outside the game's folder", async () => {
        dir(fortnite);
        dir(manifests, ["A.item", "B.item"]);
        file(join(manifests, "A.item"), JSON.stringify({ DisplayName: "X", AppName: "x?action=uninstall", CatalogNamespace: "fn", CatalogItemId: "i", InstallLocation: fortnite }));
        file(join(manifests, "B.item"), JSON.stringify({ DisplayName: "Y", AppName: "y", CatalogNamespace: "fn", CatalogItemId: "i", InstallLocation: fortnite, LaunchExecutable: "../../Windows/System32/cmd.exe" }));
        const games = await stores.epicGames(base);
        expect(games.map((game) => game.label)).toEqual(["Y"]);
        expect(games[0]?.icon).toBeUndefined();
    });

    it("leaves out content installed inside another game, as Fortnite's own modes are", async () => {
        dir(fortnite);
        dir(manifests, ["A.item", "B.item", "C.item"]);
        file(join(manifests, "A.item"), JSON.stringify({
            DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5",
            InstallLocation: fortnite, AppCategories: ["games", "applications"], MainGameAppName: "", bIsApplication: true
        }));
        // The fields a real "Save the World" manifest carries: hidden, not an application, inside Fortnite.
        file(join(manifests, "B.item"), JSON.stringify({
            DisplayName: "Fortnite Save the World Content", AppName: "aa31f9e94e844b299ca757d1d0b97a09", CatalogNamespace: "fn",
            CatalogItemId: "0b41f0192f7f4f2691684581aedc0778", InstallLocation: fortnite, AppCategories: ["hidden"],
            MainGameAppName: "Fortnite", bIsApplication: false
        }));
        // Named after its game but missing the application flag: still part of it.
        file(join(manifests, "C.item"), JSON.stringify({
            DisplayName: "LEGO Fortnite Content", AppName: "94bc5ec13f8f438c97fdbef3e9019e27", CatalogNamespace: "fn",
            CatalogItemId: "b619cf61a4144d67bd753dc990637e7c", InstallLocation: fortnite, MainGameAppName: "Fortnite"
        }));
        expect((await stores.epicGames(base)).map((game) => game.label)).toEqual(["Fortnite"]);
    });

    it("ranks Fortnite first for \"fortnite\" and \"fort\", ahead of other installed games that share the letters", async () => {
        const other = (name: string) => join(base, "Games", name);
        dir(fortnite);
        for (const name of ["FortSolis", "ComfortZone", "RocketLeague"]) dir(other(name));
        // The other games come first on disk, so listing order cannot be what puts Fortnite on top.
        dir(manifests, ["1.item", "2.item", "3.item", "4.item", "5.item"]);
        file(join(manifests, "1.item"), JSON.stringify({ DisplayName: "Fort Solis", AppName: "FortSolis", CatalogNamespace: "fs", CatalogItemId: "i1", InstallLocation: other("FortSolis"), AppCategories: ["games"] }));
        file(join(manifests, "2.item"), JSON.stringify({ DisplayName: "Comfort Zone", AppName: "ComfortZone", CatalogNamespace: "cz", CatalogItemId: "i2", InstallLocation: other("ComfortZone"), AppCategories: ["games"] }));
        file(join(manifests, "3.item"), JSON.stringify({ DisplayName: "Rocket League", AppName: "Sugar", CatalogNamespace: "rl", CatalogItemId: "i3", InstallLocation: other("RocketLeague"), AppCategories: ["games"] }));
        file(join(manifests, "4.item"), JSON.stringify({
            DisplayName: "Fortnite Save the World Content", AppName: "aa31f9e94e844b299ca757d1d0b97a09", CatalogNamespace: "fn",
            CatalogItemId: "0b41f0192f7f4f2691684581aedc0778", InstallLocation: fortnite, AppCategories: ["hidden"],
            MainGameAppName: "Fortnite", bIsApplication: false
        }));
        // Fortnite as it was when it went missing: Epic updating it.
        file(join(manifests, "5.item"), JSON.stringify({
            DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5",
            InstallLocation: fortnite, LaunchExecutable: "FortniteGame/Binaries/Win64/FortniteLauncher.exe",
            AppCategories: ["public", "games", "applications"], MainGameAppName: "", bIsApplication: true, bIsIncompleteInstall: true
        }));
        file(join(fortnite, "FortniteGame", "Binaries", "Win64", "FortniteLauncher.exe"), "exe");
        const games = (await stores.epicGames(base)).map((game) => ({ ...game, context: "" }));
        expect(games.map((game) => game.label)).toEqual(["Fort Solis", "Comfort Zone", "Rocket League", "Fortnite"]);
        for (const query of ["fortnite", "fort", "Fortnite", "FORT"]) {
            const [first] = rankedMatches(query, games, 8, (game) => `app:${game.path}`, new Map());
            expect(first?.path, query).toBe("epic:Fortnite");
        }
    });

    it("keeps a game listed while Epic updates it, and hides a first install that never finished", async () => {
        const fresh = join(base, "Games", "NewGame");
        dir(fortnite);
        dir(fresh);
        dir(manifests, ["A.item", "B.item"]);
        // Epic sets the same flag for an update and a first install; only the update has its executable on disk.
        file(join(manifests, "A.item"), JSON.stringify({
            DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5",
            InstallLocation: fortnite, LaunchExecutable: "FortniteGame/Binaries/Win64/FortniteLauncher.exe", bIsIncompleteInstall: true
        }));
        file(join(fortnite, "FortniteGame", "Binaries", "Win64", "FortniteLauncher.exe"), "exe");
        file(join(manifests, "B.item"), JSON.stringify({
            DisplayName: "New Game", AppName: "NewGame", CatalogNamespace: "ng", CatalogItemId: "i", InstallLocation: fresh,
            LaunchExecutable: "Binaries/NewGame.exe", bIsIncompleteInstall: true
        }));
        const games = await stores.epicGames(base);
        expect(games.map((game) => [game.label, game.updating])).toEqual([["Fortnite", true]]);
        expect(games[0]?.launch).toEqual({ kind: "uri", uri: "com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=launch&silent=true" });
    });

    it("gives no folder to an engine, so running it is never a game", async () => {
        const engine = join(base, "Epic Games", "UE_5.3");
        dir(engine);
        dir(manifests, ["E.item"]);
        file(join(manifests, "E.item"), JSON.stringify({ DisplayName: "Unreal Engine", AppName: "UE_5.3", CatalogNamespace: "ue", CatalogItemId: "i", InstallLocation: engine }));
        const [app] = await stores.epicGames(base);
        expect(app?.label).toBe("Unreal Engine");
        expect(app?.folder).toBeUndefined();
    });

    it("lists nothing when Epic is not installed", async () => {
        expect(await stores.epicGames(base)).toEqual([]);
    });
});

describe("the new Epic Games Launcher", () => {
    const local = join(base, "Local");
    const root = join(local, "com.epicgames.eglv2");
    const log = join(root, "installations.jsonl");
    const catalog = join(root, "cache", "prod", "catalog-cache.json");
    const fortnite = join(base, "Games", "Fortnite");
    const record = (fields: Record<string, unknown>) =>
        JSON.stringify({ platform: "Windows", namespace: "fn", ...fields });
    const LINK = "com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=launch&silent=true";

    it("lists a game from its install log, the last record of an install winning, launched through Epic", async () => {
        dir(fortnite, ["FortniteGame"]);
        file(log, [
            JSON.stringify({ version: 1, writtenAt: "2026-12-20T00:00:00Z", entries: 3 }),
            record({ installationId: "A", complete: false, dir: fortnite, itemId: "4fe75bbc5a674f4f9b356b5c90567da5", artifactId: "Fortnite" }),
            // Content installed inside it: part of the game, not a game.
            record({ installationId: "B", complete: true, dir: fortnite, itemId: "b619cf61a4144d67bd753dc990637e7c", artifactId: "94bc5ec13f8f438c97fdbef3e9019e27", parentInstallationId: "A" }),
            "{ not json",
            record({ installationId: "A", complete: true, dir: fortnite, itemId: "4fe75bbc5a674f4f9b356b5c90567da5", artifactId: "Fortnite" })
        ].join("\r\n"));
        file(catalog, JSON.stringify({ items: { "4fe75bbc5a674f4f9b356b5c90567da5": { item: { title: "Fortnite" } } } }));
        const games = await stores.epicV2Games(local);
        expect(games).toEqual([{
            label: "Fortnite",
            path: "epic:Fortnite",
            launch: { kind: "uri", uri: LINK },
            store: "epic:fn:4fe75bbc5a674f4f9b356b5c90567da5",
            folder: fortnite
        }]);
        expect(stores.isVettedLaunchUri(LINK)).toBe(true);
    });

    it("keeps a game being updated, names it by its folder without a catalog, and refuses ids that would change the link", async () => {
        const among = join(base, "Games", "AmongUs");
        dir(fortnite, ["FortniteGame"]);
        dir(among);
        file(log, [
            record({ installationId: "A", complete: false, dir: fortnite, itemId: "item1", artifactId: "app1" }),
            // An install that never finished: nothing in its folder yet.
            record({ installationId: "C", complete: false, dir: among, itemId: "item2", artifactId: "app2" }),
            record({ installationId: "D", complete: true, dir: fortnite, itemId: "item3", artifactId: "x?action=uninstall" })
        ].join("\n"));
        const games = await stores.epicV2Games(local);
        expect(games.map((game) => [game.label, game.updating ?? false])).toEqual([["Fortnite", true]]);
    });

    it("lists a game both launchers know once, from the new one", async () => {
        const manifests = join(base, "Epic", "EpicGamesLauncher", "Data", "Manifests");
        dir(fortnite, ["FortniteGame"]);
        dir(manifests, ["A.item"]);
        file(join(manifests, "A.item"), JSON.stringify({ DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5", InstallLocation: fortnite }));
        file(log, record({ installationId: "A", complete: true, dir: fortnite, itemId: "4fe75bbc5a674f4f9b356b5c90567da5", artifactId: "Fortnite" }));
        const games = await stores.allEpicGames({ LOCALAPPDATA: local, ProgramData: base }, stores.storeTally("epic"));
        expect(games.map((game) => game.path)).toEqual(["epic:Fortnite"]);
    });

    it("lists nothing, and no error, where the new launcher is not installed", async () => {
        expect(await stores.epicV2Games(local)).toEqual([]);
        expect(await stores.epicV2Games(undefined)).toEqual([]);
    });
});

describe("Steam", () => {
    const steam = join(base, "Steam");
    const second = join(base, "SteamLibrary");

    it("lists fully installed games from every library folder, without Steam's own tools", async () => {
        commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${steam}\r\n\r\n`);
        file(join(steam, "steamapps", "libraryfolders.vdf"), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${steam.replace(/\\/g, "\\\\")}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${second.replace(/\\/g, "\\\\")}"\n\t\t"apps"\n\t\t{\n\t\t\t"730"\t\t"1"\n\t\t}\n\t}\n}\n`);
        dir(join(steam, "steamapps"), ["appmanifest_228980.acf", "libraryfolders.vdf"]);
        dir(join(second, "steamapps"), ["appmanifest_730.acf", "appmanifest_570.acf"]);
        file(join(steam, "steamapps", "appmanifest_228980.acf"), `"AppState"\n{\n\t"appid"\t\t"228980"\n\t"name"\t\t"Steamworks Common Redistributables"\n\t"StateFlags"\t\t"4"\n}\n`);
        file(join(second, "steamapps", "appmanifest_730.acf"), `"AppState"\n{\n\t"appid"\t\t"730"\n\t"name"\t\t"Counter-Strike 2"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"Counter-Strike Global Offensive"\n\t// a comment\n}\n`);
        file(join(second, "steamapps", "appmanifest_570.acf"), `"AppState"\n{\n\t"appid"\t\t"570"\n\t"name"\t\t"Dota 2"\n\t"StateFlags"\t\t"1026"\n}\n`);
        file(join(steam, "appcache", "librarycache", "730_icon.jpg"), "jpg");
        expect(await stores.steamGames(undefined)).toEqual([
            {
                label: "Counter-Strike 2",
                path: "steam:730",
                launch: { kind: "uri", uri: "steam://rungameid/730" },
                icon: join(steam, "appcache", "librarycache", "730_icon.jpg"),
                folder: join(second, "steamapps", "common", "Counter-Strike Global Offensive"),
                store: "steam:730"
            }
        ]);
    });

    /** One installed game in Steam's own library, for the icon tests below. */
    const oneGame = () => {
        commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${steam}\r\n\r\n`);
        dir(join(steam, "steamapps"), ["appmanifest_1145360.acf"]);
        file(join(steam, "steamapps", "appmanifest_1145360.acf"), `"AppState"\n{\n\t"appid"\t\t"1145360"\n\t"name"\t\t"Hades"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"Hades"\n}\n`);
    };
    const uninstall = "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    const displayIcon = (icon: string) =>
        commands.set(`reg.exe query ${uninstall} /s /v DisplayIcon`, `\r\n${long(uninstall)}\\Steam App 1145360\r\n    DisplayIcon    REG_SZ    ${icon}\r\n\r\nEnd of search: 1 match(es) found.\r\n`);

    it("takes a game's icon from the library cache's per-game folder, the layout newer clients write", async () => {
        oneGame();
        dir(join(steam, "appcache", "librarycache", "1145360"), ["header.jpg", "library_600x900.jpg", "logo.png", "0123456789abcdef0123456789abcdef01234567.jpg"]);
        const [game] = await stores.steamGames(undefined);
        expect(game?.icon).toBe(join(steam, "appcache", "librarycache", "1145360", "0123456789abcdef0123456789abcdef01234567.jpg"));
    });

    it("never takes a banner from the per-game folder for the icon", async () => {
        oneGame();
        dir(join(steam, "appcache", "librarycache", "1145360"), ["header.jpg", "library_600x900.jpg", "logo.png"]);
        const [game] = await stores.steamGames(undefined);
        expect(game?.label).toBe("Hades");
        expect(game?.icon).toBeUndefined();
    });

    it("prefers the .ico the game's uninstall entry names, which its desktop shortcuts use", async () => {
        oneGame();
        const ico = join(steam, "steam", "games", "abcdefabcdefabcdefabcdefabcdefabcdefabcd.ico");
        file(ico, "ico");
        file(join(steam, "appcache", "librarycache", "1145360_icon.jpg"), "jpg");
        displayIcon(ico);
        const [game] = await stores.steamGames(undefined);
        expect(game?.icon).toBe(ico);
    });

    it("falls back to the flat cache icon when the uninstall entry's .ico is gone", async () => {
        oneGame();
        file(join(steam, "appcache", "librarycache", "1145360_icon.jpg"), "jpg");
        displayIcon(join(steam, "steam", "games", "gone.ico"));
        const [game] = await stores.steamGames(undefined);
        expect(game?.icon).toBe(join(steam, "appcache", "librarycache", "1145360_icon.jpg"));
    });

    it("gives no folder to a game whose install folder climbs out of the library", async () => {
        commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${steam}\r\n\r\n`);
        dir(join(steam, "steamapps"), ["appmanifest_10.acf"]);
        file(join(steam, "steamapps", "appmanifest_10.acf"), `"AppState"\n{\n\t"appid"\t\t"10"\n\t"name"\t\t"Odd"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"..\\\\..\\\\.."\n}\n`);
        const [game] = await stores.steamGames(undefined);
        expect(game?.label).toBe("Odd");
        expect(game?.folder).toBeUndefined();
    });

    it("leaves out a soundtrack, which Steam installs as music rather than as a program", async () => {
        commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${steam}\r\n\r\n`);
        dir(join(steam, "steamapps"), ["appmanifest_20.acf", "appmanifest_21.acf"]);
        file(join(steam, "steamapps", "appmanifest_20.acf"), `"AppState"\n{\n\t"appid"\t\t"20"\n\t"name"\t\t"Hades II"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"Hades II"\n}\n`);
        file(join(steam, "steamapps", "appmanifest_21.acf"), `"AppState"\n{\n\t"appid"\t\t"21"\n\t"name"\t\t"Hades II Soundtrack"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"Hades II Soundtrack"\n}\n`);
        dir(join(steam, "steamapps", "common", "Hades II"));
        dir(join(steam, "steamapps", "music", "Hades II Soundtrack"));
        expect((await stores.steamGames(undefined)).map((game) => game.label)).toEqual(["Hades II"]);
    });

    it("keeps a game listed while Steam updates it, and hides a first download", async () => {
        commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${steam}\r\n\r\n`);
        const acf = (id: string, name: string, flags: number, buildid: string) =>
            `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"${flags}"\n\t"installdir"\t\t"${name}"\n\t"buildid"\t\t"${buildid}"\n}\n`;
        dir(join(steam, "steamapps"), ["appmanifest_1.acf", "appmanifest_2.acf", "appmanifest_3.acf", "appmanifest_4.acf", "appmanifest_5.acf"]);
        // Update downloading: no longer fully installed, the old build still in its folder.
        file(join(steam, "steamapps", "appmanifest_1.acf"), acf("1", "Updating", 1026, "15821234"));
        dir(join(steam, "steamapps", "common", "Updating"), ["Updating.exe"]);
        // Fully installed with an update running.
        file(join(steam, "steamapps", "appmanifest_2.acf"), acf("2", "Patching", 4 | 256, "900"));
        dir(join(steam, "steamapps", "common", "Patching"), ["Patching.exe"]);
        // First download: no build installed yet, even with files already preallocated.
        file(join(steam, "steamapps", "appmanifest_3.acf"), acf("3", "Downloading", 1026, "0"));
        dir(join(steam, "steamapps", "common", "Downloading"), ["Downloading.exe"]);
        // A build id but an empty folder: nothing to play.
        file(join(steam, "steamapps", "appmanifest_4.acf"), acf("4", "Empty", 1026, "77"));
        dir(join(steam, "steamapps", "common", "Empty"));
        // Being uninstalled.
        file(join(steam, "steamapps", "appmanifest_5.acf"), acf("5", "Leaving", 4 | 2048, "88"));
        dir(join(steam, "steamapps", "common", "Leaving"), ["Leaving.exe"]);
        const games = await stores.steamGames(undefined);
        expect(games.map((game) => [game.label, game.updating])).toEqual([["Updating", true], ["Patching", true]]);
        expect(games[0]?.launch).toEqual({ kind: "uri", uri: "steam://rungameid/1" });
    });
    it("reads Valve's format strictly, and gives up on a broken file", () => {
        expect(stores.parseVdf(`"a" { "b" "c\\"d" }`)).toEqual({ a: { b: "c\"d" } });
        expect(stores.parseVdf(`"a" { "b" "c"`)).toBeNull();
        expect(stores.parseVdf(`"a" }`)).toBeNull();
        expect(stores.parseVdf("a b")).toBeNull();
    });
});

describe("GOG", () => {
    const hive = "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    const game = join(base, "GOG Games", "Witcher 3");

    it("starts the primary play task inside the game's folder, and nothing that takes arguments", async () => {
        commands.set(`reg.exe query ${hive} /s /f GOG.com /d /e`, `\r\n${long(hive)}\\1207664663_is1\r\n    Publisher    REG_SZ    GOG.com\r\n\r\n${long(hive)}\\1495134320_is1\r\n    Publisher    REG_SZ    GOG.com\r\n\r\nEnd of search: 2 match(es) found.\r\n`);
        commands.set(`reg.exe query ${hive}\\1207664663_is1`, `\r\n${long(hive)}\\1207664663_is1\r\n    InstallLocation    REG_SZ    ${game}\r\n    DisplayName    REG_SZ    The Witcher 3\r\n`);
        commands.set(`reg.exe query ${hive}\\1495134320_is1`, `\r\n${long(hive)}\\1495134320_is1\r\n    InstallLocation    REG_SZ    ${game}\r\n`);
        dir(game);
        file(join(game, "goggame-1207664663.info"), JSON.stringify({ name: "The Witcher 3: Wild Hunt", playTasks: [{ isPrimary: true, type: "FileTask", path: "bin\\x64\\witcher3.exe" }] }));
        file(join(game, "goggame-1495134320.info"), JSON.stringify({ name: "Other", playTasks: [{ isPrimary: true, type: "FileTask", path: "run.exe", arguments: "-x" }] }));
        const apps = await stores.gogGames();
        expect(apps).toEqual([
            {
                label: "The Witcher 3: Wild Hunt",
                path: "gog:1207664663",
                launch: { kind: "exe", path: join(game, "bin\\x64\\witcher3.exe"), cwd: game },
                icon: join(game, "bin\\x64\\witcher3.exe"),
                folder: game,
                store: "gog:1207664663"
            }
        ]);
    });
});

describe("GOG downloadable content", () => {
    const hive = "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    const game = join(base, "GOG Games", "Witcher 3");

    it("leaves out a DLC whose info names another game as its root", async () => {
        commands.set(`reg.exe query ${hive} /s /f GOG.com /d /e`, `\r\n${long(hive)}\\1640424747_is1\r\n    Publisher    REG_SZ    GOG.com\r\n\r\n`);
        commands.set(`reg.exe query ${hive}\\1640424747_is1`, `\r\n${long(hive)}\\1640424747_is1\r\n    InstallLocation    REG_SZ    ${game}\r\n    DisplayName    REG_SZ    Blood and Wine\r\n`);
        dir(game);
        file(join(game, "goggame-1640424747.info"), JSON.stringify({
            name: "Blood and Wine", gameId: "1640424747", rootGameId: "1207664663",
            playTasks: [{ isPrimary: true, type: "FileTask", path: "bin\\x64\\witcher3.exe" }]
        }));
        expect(await stores.gogGames()).toEqual([]);
    });
});

describe("Ubisoft Connect", () => {
    it("lists each install by its folder's name with Ubisoft's own link", async () => {
        const hive = "HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs";
        const game = join(base, "Ubisoft", "Assassin's Creed Valhalla");
        dir(game);
        commands.set(`reg.exe query ${hive} /s`, `\r\n${long(hive)}\\13504\r\n    InstallDir    REG_SZ    ${game.replace(/\\/g, "/")}/\r\n\r\n${long(hive)}\\999\r\n    InstallDir    REG_SZ    ${join(base, "gone")}\r\n`);
        const apps = await stores.ubisoftGames();
        expect(apps.map((app) => [app.label, app.launch, app.folder])).toEqual([["Assassin's Creed Valhalla", { kind: "uri", uri: "uplay://launch/13504" }, game]]);
    });
});

describe("launch links", () => {
    it("accepts only the stores' own links with ids of the expected shape", () => {
        expect(stores.isVettedLaunchUri("steam://rungameid/730")).toBe(true);
        expect(stores.isVettedLaunchUri("steam://rungameid/730/../uninstall")).toBe(false);
        expect(stores.isVettedLaunchUri("uplay://launch/13504")).toBe(true);
        expect(stores.isVettedLaunchUri("file:///C:/Windows/System32/calc.exe")).toBe(false);
        expect(stores.isPackagedAppId("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(true);
        expect(stores.isPackagedAppId("..\\..\\x!y")).toBe(false);
    });

    it("keeps reading the other stores when one fails", async () => {
        const manifests = join(base, "Epic", "EpicGamesLauncher", "Data", "Manifests");
        dir(join(base, "Fortnite"));
        dir(manifests, ["A.item"]);
        file(join(manifests, "A.item"), JSON.stringify({ DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "i", InstallLocation: join(base, "Fortnite") }));
        const apps = await stores.storeApps({ ProgramData: base });
        expect(apps.map((app) => app.path)).toEqual(["epic:Fortnite"]);
    });
});
/**
 * The layouts below are the stores' own, as the readers other launchers ship
 * parse them: Steam's two `libraryfolders.vdf` layouts (steamlocate's
 * `library.rs`, GameFinder's `LibraryFoldersManifestParser`), Epic's `.item`
 * manifest with every field Legendary's `EGLManifest` template writes, and
 * Epic's `LauncherInstalled.dat` (Playnite's `LauncherInstalled`). Paths and
 * ids are made up.
 */
describe("store files as the stores write them", () => {
    const steam = join(base, "Steam");
    const vdfPath = (path: string) => path.replace(/\\/g, "\\\\");
    const steamPath = (path: string) => commands.set("reg.exe query HKCU\\Software\\Valve\\Steam /v SteamPath", `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    ${path}\r\n\r\n`);
    const acf = (id: string, name: string) => `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"Universe"\t\t"1"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"${name}"\n\t"buildid"\t\t"1"\n}\n`;
    /** Steam's current layout: a block per library with its contents and size. */
    const current = (paths: string[]) =>
        `"libraryfolders"\n{\n${paths.map((path, at) => `\t"${at}"\n\t{\n\t\t"path"\t\t"${vdfPath(path)}"\n\t\t"label"\t\t""\n\t\t"contentid"\t\t"7719431581413562061"\n\t\t"totalsize"\t\t"0"\n\t\t"update_clean_bytes_tally"\t\t"0"\n\t\t"time_last_update_verified"\t\t"0"\n\t\t"apps"\n\t\t{\n\t\t\t"228980"\t\t"0"\n\t\t}\n\t}\n`).join("")}}\n`;

    it("reads the library paths of both libraryfolders.vdf layouts, with or without a byte order mark", () => {
        const d = "D:\\SteamLibrary";
        const e = "E:\\Games\\Steam";
        expect(stores.steamLibraryPaths(current([steam, d]))).toEqual([steam, d]);
        expect(stores.steamLibraryPaths(`\uFEFF${current([d])}`)).toEqual([d]);
        // Before 2021: a numbered key whose value is the path, beside keys that are not libraries.
        const old = `"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t\t"1634251740"\n\t"ContentStatsID"\t\t"-4377043226049123160"\n\t"1"\t\t"${vdfPath(d)}"\n\t"2"\t\t"${vdfPath(e)}"\n}\n`;
        expect(stores.steamLibraryPaths(old)).toEqual([d, e]);
        // A list the parser refuses - cut off mid-write - still gives up the paths it holds.
        expect(stores.parseVdf(current([d]).slice(0, -3))).toBeNull();
        expect(stores.steamLibraryPaths(current([d]).slice(0, -3))).toEqual([d]);
        // A relative path is never a library.
        expect(stores.steamLibraryPaths(`"libraryfolders"\n{\n\t"1"\t\t"steamapps"\n}\n`)).toEqual([]);
    });

    it("finds a library only config\\libraryfolders.vdf lists, the copy Steam keeps current", async () => {
        const d = "D:\\SteamLibrary";
        steamPath(steam);
        dir(join(steam, "steamapps"), []);
        file(join(steam, "steamapps", "libraryfolders.vdf"), current([steam]));
        file(join(steam, "config", "libraryfolders.vdf"), current([steam, d]));
        dir(join(d, "steamapps"), ["appmanifest_1145360.acf"]);
        file(join(d, "steamapps", "appmanifest_1145360.acf"), acf("1145360", "Hades"));
        expect((await stores.steamGames(undefined, undefined, "")).map((game) => game.path)).toEqual(["steam:1145360"]);
    });

    it("finds Steam by the machine's InstallPath when this user's SteamPath is not there", async () => {
        const elsewhere = "D:\\Steam";
        commands.set("reg.exe query HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam /v InstallPath", `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Valve\\Steam\r\n    InstallPath    REG_SZ    ${elsewhere}\r\n\r\n`);
        dir(join(elsewhere, "steamapps"), ["appmanifest_570.acf"]);
        file(join(elsewhere, "steamapps", "appmanifest_570.acf"), acf("570", "Dota 2"));
        expect((await stores.steamGames(undefined, undefined, "")).map((game) => game.label)).toEqual(["Dota 2"]);
    });

    it("finds a library on another drive that no list names, and says where it looked and what it left out", async () => {
        const tally = stores.storeTally("steam");
        dir(join("E:\\SteamLibrary", "steamapps"), ["appmanifest_730.acf", "appmanifest_228980.acf", "appmanifest_9.acf"]);
        file(join("E:\\SteamLibrary", "steamapps", "appmanifest_730.acf"), acf("730", "Counter-Strike 2"));
        file(join("E:\\SteamLibrary", "steamapps", "appmanifest_228980.acf"), acf("228980", "Steamworks Common Redistributables"));
        file(join("E:\\SteamLibrary", "steamapps", "appmanifest_9.acf"), `"AppState"\n{\n\t"appid"\t\t"9"\n`);
        const games = await stores.steamGames(join(base, "Program Files (x86)"), tally, "DE");
        expect(games.map((game) => game.label)).toEqual(["Counter-Strike 2"]);
        expect(tally.report(games.length)).toEqual({
            store: "steam",
            places: [{ path: join(base, "Program Files (x86)", "Steam"), found: false }, { path: "E:\\SteamLibrary", found: true }],
            found: 1,
            skipped: [{ reason: "tool", count: 1 }, { reason: "unreadable", count: 1 }]
        });
    });

    const manifests = join(base, "Epic", "EpicGamesLauncher", "Data", "Manifests");
    /** Every field Legendary's template writes, as Epic leaves them on a game it did not fill in. */
    const legendary = {
        AppCategories: ["public", "games", "applications"], AppName: "", AppVersionString: "", BaseURLs: [], BuildLabel: "", CatalogItemId: "",
        CatalogNamespace: "", ChunkDbs: [], CompatibleApps: [], DisplayName: "", FormatVersion: 0, FullAppName: "", HostInstallationGuid: "",
        InstallComponents: [], InstallLocation: "", InstallSessionId: "", InstallSize: 0, InstallTags: [], InstallationGuid: "", LaunchCommand: "",
        LaunchExecutable: "", MainGameAppName: "", MainWindowProcessName: "", MandatoryAppFolderName: "", ManifestLocation: "", OwnershipToken: "",
        PrereqIds: [], ProcessNames: [], StagingLocation: "", TechnicalType: "", VaultThumbnailUrl: "", VaultTitleText: "", bCanRunOffline: true,
        bIsApplication: true, bIsExecutable: true, bIsIncompleteInstall: false, bIsManaged: false, bNeedsValidation: false, bRequiresAuth: true
    };

    it("lists an Epic game whose manifest leaves its name empty, carries a byte order mark or a field of another type", async () => {
        const fortnite = join(base, "Epic Games", "Fortnite");
        dir(fortnite);
        dir(manifests, ["A.item", "B.item"]);
        file(join(manifests, "A.item"), `\uFEFF${JSON.stringify({ ...legendary, AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5", InstallLocation: fortnite })}`);
        const odd = join(base, "Epic Games", "Odd");
        dir(odd);
        file(join(manifests, "B.item"), JSON.stringify({ ...legendary, DisplayName: "Odd", AppName: "Odd", CatalogNamespace: "od", CatalogItemId: "i", InstallLocation: odd, TechnicalType: null, AppCategories: ["games", 7], InstallTags: null, MainGameAppName: null }));
        expect((await stores.epicGames(base)).map((game) => [game.label, game.path])).toEqual([["Fortnite", "epic:Fortnite"], ["Odd", "epic:Odd"]]);
    });

    it("reads Epic's manifests where its own EOS key says, with a folder written with forward slashes", async () => {
        const moved = "D:\\EpicData\\Manifests";
        commands.set("reg.exe query HKCU\\Software\\Epic Games\\EOS /v ModSdkMetadataDir", `\r\nHKEY_CURRENT_USER\\Software\\Epic Games\\EOS\r\n    ModSdkMetadataDir    REG_SZ    D:/EpicData/Manifests\r\n\r\n`);
        const fortnite = "D:\\Games\\Fortnite";
        dir(fortnite);
        dir(moved, ["A.item"]);
        file(join(moved, "A.item"), JSON.stringify({ ...legendary, DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "4fe75bbc5a674f4f9b356b5c90567da5", InstallLocation: "D:/Games/Fortnite/", MainGameAppName: "fortnite" }));
        const tally = stores.storeTally("epic");
        const [game, ...rest] = await stores.epicGames(base, tally);
        expect(rest).toEqual([]);
        expect(game?.folder).toBe(fortnite);
        expect(tally.report(1).places).toEqual([{ path: moved, found: true }, { path: manifests, found: false }]);
    });

    it("takes the folder LauncherInstalled.dat has for a game moved since its manifest was written", async () => {
        const now = "E:\\Epic Games\\Fortnite";
        dir(now);
        dir(manifests, ["A.item", "B.item"]);
        file(join(manifests, "A.item"), JSON.stringify({ ...legendary, DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "i", InstallLocation: "C:\\Old\\Fortnite" }));
        file(join(manifests, "B.item"), JSON.stringify({ ...legendary, DisplayName: "Gone", AppName: "Gone", CatalogNamespace: "g", CatalogItemId: "i", InstallLocation: "C:\\Old\\Gone" }));
        file(join(base, "Epic", "UnrealEngineLauncher", "LauncherInstalled.dat"), JSON.stringify({ InstallationList: [{ InstallLocation: now, NamespaceId: "fn", ItemId: "i", ArtifactId: "Fortnite", AppVersion: "1", AppName: "Fortnite" }] }));
        const tally = stores.storeTally("epic");
        const games = await stores.epicGames(base, tally);
        expect(games.map((game) => [game.label, game.folder])).toEqual([["Fortnite", now]]);
        expect(tally.report(games.length).skipped).toEqual([{ reason: "missingFolder", count: 1 }]);
    });

    it("reports what every game store saw beside the apps it lists", async () => {
        const fortnite = join(base, "Fortnite");
        dir(fortnite);
        dir(manifests, ["A.item"]);
        file(join(manifests, "A.item"), JSON.stringify({ DisplayName: "Fortnite", AppName: "Fortnite", CatalogNamespace: "fn", CatalogItemId: "i", InstallLocation: fortnite }));
        const { apps, reports } = await stores.storeAppsReport({ ProgramData: base });
        expect(apps.map((app) => app.path)).toEqual(["epic:Fortnite"]);
        expect(reports.map((report) => [report.store, report.found])).toEqual([["steam", 0], ["epic", 1], ["gog", 0], ["ubisoft", 0]]);
    });
});
