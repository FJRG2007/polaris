/**
 * Phone pads for a game on a Polaris TV. The TV has no session: its show cookie
 * (`lib/tv/show/service`) stands for the sender, and only for opening pads for
 * the game on the screen and using the pads it opened. A party game has a match
 * instead of pads, so its show reaches none of this.
 *
 * Server-only.
 */

import type { Show } from "@/lib/tv/show/shows";
import { viewedShow } from "@/lib/tv/show/service";

export interface TvPadShow {
    readonly show: Show;
    readonly gameId: string;
}

/** The running framed game this request's cookie is for, or null. */
export async function tvPadShow(request: Request): Promise<TvPadShow | null> {
    const show = await viewedShow(request);
    return show?.content.kind === "game" && !show.content.match
        ? { show, gameId: show.content.gameId }
        : null;
}
