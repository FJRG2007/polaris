/**
 * Whether the "Polaris is now at <address>" banner is shown. Pure.
 *
 * It tells the person where Polaris went, so it has nothing to say to one who
 * already reached it there, and nothing once they dismissed this move - on any
 * browser, the desktop app or the extension page, since the dismissal is kept
 * against the account (`dismissLanMoveAction`).
 */

export interface LanMoveShown {
    readonly move: { readonly to: string; readonly at: string } | null;
    /** The `at` of the move this person dismissed, here or on the server. */
    readonly dismissedAt: string | null;
    /** The host this page was loaded from, when known. */
    readonly hostname: string | null;
}

export function lanMoveShown({ move, dismissedAt, hostname }: LanMoveShown): boolean {
    if (!move) return false;
    if (dismissedAt === move.at) return false;
    if (hostname !== null && hostname.toLowerCase() === move.to.toLowerCase()) return false;
    return true;
}

/** The setting that holds the move an account dismissed. */
export function lanMoveDismissedKey(userId: string): string {
    return `network.lanMoveDismissed.${userId}`;
}
