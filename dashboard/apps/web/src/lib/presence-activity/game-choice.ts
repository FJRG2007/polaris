/**
 * Which of the games a computer reports running is the one to show.
 *
 * The desktop app reads the list of running programs and may find several that
 * look like games: a live wallpaper from a Steam library and the game somebody
 * is actually in. It sends its best guess first and the rest beside it; only
 * this server knows which of them its store calls software, so the choice is
 * made here, from one rule: a game that is not hidden beats software, software
 * beats nothing, and among equals the desktop app's own order stands.
 */

/** One running program the app took for a game, as this server has classified it. */
export interface GameCandidate<T> {
    readonly game: T;
    /** What its store says it is: a game, or software that lives in a library. */
    readonly kind: "game" | "app";
    /** Whether its owner chose not to share it. */
    readonly hidden: boolean;
}

/** The candidate to show, or null when everything running is hidden or there is nothing. */
export function pickGame<T>(candidates: readonly GameCandidate<T>[]): T | null {
    const shareable = candidates.filter((entry) => !entry.hidden);
    return (shareable.find((entry) => entry.kind === "game") ?? shareable[0])?.game ?? null;
}
