/**
 * A game no list here knows, told by how it is built: the files a game engine
 * puts beside the program it runs as, or the Steam library it runs from.
 *
 * The installed stores answer for most games by folder (`launcher-stores`), and
 * that stays the better answer, since it carries the store's own name. This is
 * for what they miss: a game copied to a folder by hand, one from a store with
 * no reader, and one installed since the stores were last read.
 */

import { win32 } from "node:path";
import { readdir } from "node:fs/promises";
import { canonicalGameName, isGenericGameName } from "@polaris/core/generic-game-names";

/** Folders that hold many games, so never the name of one. */
export const LIBRARY_FOLDER = /^(program files|program files \(x86\)|games|steamapps|common|steamlibrary|epic games|gog galaxy|xboxgames|content)$/i;

/** Folders people keep all sorts of things in, so never the name of a game. */
const PERSONAL_FOLDER = /^(users|downloads|desktop|documents|onedrive|appdata|local|roaming|programs|temp)$/i;

/** Folders of a Steam library that are Steam's own: its runtimes and compatibility layers. */
const STEAM_TOOL = /^(proton\b.*|steamlinuxruntime.*|steamworks.*|steamvr|steam controller configs|wallpaper_engine)$/i;

/** Where the stores install games, so a program started there that no listing knows is a new one. */
const STORE_LIBRARY = /\\(?:steamapps\\common|xboxgames|epic games|gog games|gog galaxy\\games|ea games|origin games|riot games|ubisoft game launcher\\games|amazon games\\library)\\/i;

/** An Unreal Engine game's own program, whatever the game: `<Project>-Win64-Shipping.exe`, also wrapped by an anti-cheat. */
const UNREAL = /-(?:win64|wingdk|win32|winarm64)-shipping(?:_[a-z_]+)?\.exe$/i;

/**
 * A game's name from its executable's path: the nearest folder above it that is
 * neither a build folder (`bin`, `x64`, `Binaries\Win64`), a runtime (`jdk-21`,
 * `Java`) nor a library folder, else the executable's own name - and empty when
 * that is a runtime too (`java.exe`): such a program is not a game, and "bin" or
 * "java" beside somebody's name is false. The words are the ones the server
 * drops (`isGenericGameName`), so the two never disagree.
 */
export function gameNameFromExe(exe: string): string {
    const parts = win32.dirname(exe).split(/[\\/]+/).filter(Boolean).slice(1);
    for (const part of parts.reverse()) {
        if (LIBRARY_FOLDER.test(part) || PERSONAL_FOLDER.test(part)) break;
        if (!isGenericGameName(part)) return canonicalGameName(part);
    }
    const own = win32.basename(exe, win32.extname(exe)).replace(/-(?:win64|wingdk|win32|winarm64)-shipping.*$/i, "");
    return isGenericGameName(own) ? "" : canonicalGameName(own);
}

/** Whether these files, listed beside `exe`, are a game engine's: Unity, Godot, GameMaker or Ren'Py. */
export function isEngineFolder(exe: string, files: readonly string[]): boolean {
    const beside = new Set(files.map((file) => file.toLowerCase()));
    const own = win32.basename(exe, win32.extname(exe)).toLowerCase();
    return beside.has("unityplayer.dll") || beside.has(`${own}_data`) || beside.has(`${own}.pck`) || beside.has("data.win") || beside.has("renpy");
}

/** Whether `path` is inside a store's library, whichever game it is. */
export function inStoreLibrary(path: string): boolean {
    return STORE_LIBRARY.test(path.replace(/\//g, "\\"));
}

/** The game's folder name in a Steam library (`.../steamapps/common/<name>/...`), or null. */
export function steamLibraryGame(path: string): string | null {
    const name = /[\\/]steamapps[\\/]common[\\/]([^\\/]+)[\\/]/i.exec(path)?.[1]?.trim();
    return name && !STEAM_TOOL.test(name) && !isGenericGameName(name) ? canonicalGameName(name) : null;
}

/** The most programs remembered, far above what one session starts. */
const MAX_KNOWN = 2000;

/** Tells an engine's game by its program, reading each program's folder once. */
export class EngineGames {
    private readonly known = new Map<string, Promise<string | null>>();

    constructor(private readonly list: (folder: string) => Promise<readonly string[]> = (folder) => readdir(folder)) {}

    /** The game's name when `exe` was built with an engine this knows, or null. */
    nameOf(exe: string): Promise<string | null> {
        const key = exe.toLowerCase();
        const before = this.known.get(key);
        if (before) return before;
        if (this.known.size >= MAX_KNOWN) this.known.clear();
        const answer = this.look(exe).catch(() => null);
        this.known.set(key, answer);
        return answer;
    }

    private async look(exe: string): Promise<string | null> {
        if (!UNREAL.test(exe) && !isEngineFolder(exe, await this.list(win32.dirname(exe)))) return null;
        return gameNameFromExe(exe) || null;
    }
}
