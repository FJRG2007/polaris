/**
 * Which game a program is: one key and one name per game, however many
 * programs it runs as and whatever a computer called it.
 *
 * A game is keyed by the program that runs it (`gameKeyOf`), but one game is
 * often several programs - Fortnite starts as `FortniteLauncher.exe` and runs as
 * `FortniteClient-Win64-Shipping.exe`, or the same with `_EAC_EOS` or `_BE` on it
 * - and a desktop app that found it by its folder named it after that folder
 * ("FortniteGame") instead of the game. Each of those was a game of its own:
 * listed three times in Registered games, hidden one program at a time, and
 * counted three times in the playtime.
 *
 * So every game this list knows is keyed by its first program and named by its
 * name, whichever program or name it arrived as; a game it does not know is the
 * same game as one already remembered under the same name. The desktop app
 * matches running programs against this list, and the server folds whatever any
 * desktop app sends - older ones included - into it before anything is stored.
 *
 * Deliberately short and deliberately exact. A name that many programs share -
 * `java`, `javaw.exe`, `python` - is never on it, because "Playing Minecraft"
 * beside somebody running a build tool is a false thing said about them in front
 * of everybody they know. A game running through a compatibility layer on Linux
 * keeps its Windows program name, which is why most entries have only the `.exe`
 * form and still match there.
 *
 * Bundled from source by the desktop app, so it imports nothing but the generic
 * names it sits beside.
 */

import { canonicalGameName, isGenericGameName } from "./generic-game-names.js";

export interface KnownGame {
    /** What the card says: "Playing <name>". */
    readonly name: string;
    /** The programs that mean it is running, lowercased, without a folder. The
     *  first is the game's key wherever it is stored. */
    readonly programs: readonly string[];
}

export const KNOWN_GAMES: readonly KnownGame[] = [
    { name: "Among Us", programs: ["among us.exe"] },
    { name: "Apex Legends", programs: ["r5apex.exe"] },
    { name: "ARK: Survival Evolved", programs: ["shootergame.exe"] },
    { name: "Baldur's Gate 3", programs: ["bg3.exe", "bg3_dx11.exe"] },
    { name: "Celeste", programs: ["celeste.exe"] },
    { name: "Counter-Strike 2", programs: ["cs2.exe", "cs2"] },
    { name: "Cyberpunk 2077", programs: ["cyberpunk2077.exe"] },
    { name: "Dead by Daylight", programs: ["deadbydaylight-win64-shipping.exe"] },
    { name: "Dota 2", programs: ["dota2.exe", "dota2"] },
    { name: "Elden Ring", programs: ["eldenring.exe"] },
    { name: "Factorio", programs: ["factorio.exe", "factorio"] },
    { name: "FiveM", programs: ["fivem.exe"] },
    {
        name: "Fortnite",
        // The client as Epic ships it, its anti-cheat-wrapped builds, and the
        // launcher Epic starts it through.
        programs: [
            "fortniteclient-win64-shipping.exe",
            "fortniteclient-win64-shipping_eac_eos.exe",
            "fortniteclient-win64-shipping_eac.exe",
            "fortniteclient-win64-shipping_be.exe",
            "fortnitelauncher.exe"
        ]
    },
    { name: "Genshin Impact", programs: ["genshinimpact.exe"] },
    { name: "Grand Theft Auto V", programs: ["gta5.exe"] },
    {
        // The 2025 edition, a separate program; `_be` is its BattlEye-wrapped build.
        name: "Grand Theft Auto V Enhanced",
        programs: ["gta5_enhanced.exe", "gta5_enhanced_be.exe"]
    },
    { name: "Helldivers 2", programs: ["helldivers2.exe"] },
    { name: "Hollow Knight", programs: ["hollow_knight.exe"] },
    { name: "Lethal Company", programs: ["lethal company.exe"] },
    { name: "League of Legends", programs: ["league of legends.exe"] },
    { name: "Minecraft", programs: ["minecraft.windows.exe"] },
    { name: "osu!", programs: ["osu!.exe"] },
    { name: "Overwatch 2", programs: ["overwatch.exe"] },
    { name: "Palworld", programs: ["palworld-win64-shipping.exe"] },
    { name: "PUBG: Battlegrounds", programs: ["tslgame.exe"] },
    { name: "Rainbow Six Siege", programs: ["rainbowsix.exe"] },
    { name: "Roblox", programs: ["robloxplayerbeta.exe"] },
    { name: "Rocket League", programs: ["rocketleague.exe"] },
    { name: "Rust", programs: ["rustclient.exe"] },
    { name: "Sea of Thieves", programs: ["sotgame.exe"] },
    { name: "Terraria", programs: ["terraria.exe"] },
    { name: "The Sims 4", programs: ["ts4_x64.exe"] },
    { name: "Valheim", programs: ["valheim.exe"] },
    { name: "VALORANT", programs: ["valorant-win64-shipping.exe"] },
    { name: "World of Warcraft", programs: ["wow.exe"] }
];

/** A game as it is stored: its key and the name it is shown by. */
export interface GameIdentity {
    readonly key: string;
    readonly name: string;
}

/** A game's name as two are compared: its known name for an alias, trimmed, lowercased. */
export function gameNameKey(name: string): string {
    return canonicalGameName(name).trim().toLowerCase();
}

const BY_PROGRAM = new Map(
    KNOWN_GAMES.flatMap((game) => game.programs.map((program) => [program, game] as const))
);
const BY_NAME = new Map(KNOWN_GAMES.map((game) => [gameNameKey(game.name), game] as const));

/** The listed game a program or a name is, by the program first. */
export function knownGameOf(game: { key: string; name?: string }): KnownGame | undefined {
    return (
        BY_PROGRAM.get(game.key) ?? (game.name ? BY_NAME.get(gameNameKey(game.name)) : undefined)
    );
}

/** Every program a key stands for: all of a listed game's, or the key alone. */
export function gameProgramsOf(key: string): readonly string[] {
    return BY_PROGRAM.get(key)?.programs ?? [key];
}

/**
 * The one identity of a game reported or stored as `game`.
 *
 * A listed game is its first program and its listed name. Otherwise a game
 * already remembered under the same name (`known`, newest first) is that game,
 * so two programs of one store game are one entry, unless that name is a
 * folder's or a runtime's; and failing both it is the program it arrived as,
 * named without its alias. `custom` are the programs the
 * account named itself: the name they gave is kept, the key is still the game's.
 */
export function identifyGame(
    game: GameIdentity,
    known: readonly GameIdentity[] = [],
    custom: ReadonlySet<string> = new Set()
): GameIdentity {
    const listed = knownGameOf(game);
    const own = custom.has(game.key);
    if (listed) {
        const key = listed.programs[0] ?? game.key;
        return { key, name: own ? game.name : listed.name };
    }
    const name = own ? game.name : canonicalGameName(game.name);
    const wanted = isGenericGameName(game.name) ? undefined : gameNameKey(game.name);
    const same = known.find(
        (entry) =>
            entry.key === game.key || (wanted !== undefined && gameNameKey(entry.name) === wanted)
    );
    return { key: same?.key ?? game.key, name };
}

/** A game remembered as seen, by when. */
export interface SeenEntry extends GameIdentity {
    readonly seenAt: string;
}

/**
 * Remembered games folded into one entry per game, newest first, with where
 * each key went. Two entries are one game when `identifyGame` says so; the
 * merged one keeps the newest time it was seen and the newest entry's name.
 */
export function mergeSeenGames<T extends SeenEntry>(
    seen: readonly T[],
    custom: ReadonlySet<string> = new Set()
): { seen: T[]; moved: Map<string, string> } {
    const ordered = [...seen].sort((a, b) => b.seenAt.localeCompare(a.seenAt));
    const merged: T[] = [];
    const moved = new Map<string, string>();
    for (const entry of ordered) {
        const identity = identifyGame(entry, merged, custom);
        const at = merged.findIndex((kept) => kept.key === identity.key);
        if (at < 0) merged.push({ ...entry, key: identity.key, name: identity.name });
        if (identity.key !== entry.key) moved.set(entry.key, identity.key);
    }
    return { seen: merged, moved };
}

/**
 * A hide list read against merged games: every key replaced by the key its
 * game is now kept under, once each. A game is hidden when any program or name
 * it was ever hidden under was, so merging never shows one somebody turned off.
 */
export function mergeHiddenGames(
    hidden: readonly string[],
    moved: ReadonlyMap<string, string>
): string[] {
    const next = hidden.map((key) => moved.get(key) ?? identifyGame({ key, name: "" }).key);
    return [...new Set(next)];
}

/**
 * Whether a game is hidden: its identity or the program it arrived as is on
 * the list, or a program of the same listed game is (a hide saved before games
 * were merged).
 */
export function isGameHidden(
    hidden: readonly string[],
    game: GameIdentity,
    identity: GameIdentity = game
): boolean {
    if (hidden.length === 0) return false;
    const keys = new Set([game.key, ...gameProgramsOf(identity.key)]);
    return hidden.some((key) => keys.has(key));
}

/**
 * Software that runs all day beside whatever somebody does and is never what
 * they are doing: a desktop wallpaper, the VR runtime's services. Discord does
 * not show these either. They are never the current activity and never a line
 * in Recent activity, by store id, by program, or - for a desktop app that
 * reports neither - by name.
 */
export const AMBIENT_STORE_REFS: ReadonlySet<string> = new Set([
    "steam:431960", // Wallpaper Engine
    "steam:250820" // SteamVR
]);

/** Program names (lowercased) of ambient software and its helpers. */
export const AMBIENT_PROGRAMS: ReadonlySet<string> = new Set([
    "wallpaper32.exe",
    "wallpaper64.exe",
    "wallpaperservice32.exe",
    "webwallpaper32.exe",
    "vrserver.exe",
    "vrmonitor.exe",
    "vrcompositor.exe",
    "vrdashboard.exe",
    "vrstartup.exe",
    "vrwebhelper.exe"
]);

const AMBIENT_NAMES: ReadonlySet<string> = new Set(["wallpaper engine", "steamvr"]);

/** Whether this is ambient software (see `AMBIENT_STORE_REFS`) rather than something being done. */
export function isAmbientGame(game: {
    key?: string;
    name?: string;
    store?: string | null;
}): boolean {
    return (
        (game.store != null && AMBIENT_STORE_REFS.has(game.store)) ||
        (game.key !== undefined && AMBIENT_PROGRAMS.has(game.key.trim().toLowerCase())) ||
        (game.name !== undefined && AMBIENT_NAMES.has(game.name.trim().toLowerCase()))
    );
}
