/** Which picture stands for a thing in a year in review. */

import { artRoute } from "@/lib/presence-activity/game-art-sources";
import { nameRefOf } from "@/lib/presence-activity/game-art-lookup";

/** Wide enough for the large first place on a dense screen, without the original's weight. */
const WANTED_PX = 224;
/** The star Last.fm answers for every artist and for songs it has no cover of. */
const LASTFM_PLACEHOLDER = "2a96cbd8b46e442fc41c2b86b821562f";

export interface OfferedImage {
    readonly url: string;
    readonly width?: number | null;
}

/** The smallest one that is big enough, else the largest; https only. */
export function pickImage(images: readonly OfferedImage[] | undefined): string | null {
    const usable = (images ?? [])
        .filter((image) => image.url.startsWith("https://"))
        .filter((image) => !image.url.includes(LASTFM_PLACEHOLDER))
        .sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
    const enough = usable.find((image) => (image.width ?? 0) >= WANTED_PX);
    return (enough ?? usable[usable.length - 1])?.url ?? null;
}

/** A game's picture as this server serves it; it is looked up when first asked for. */
export function gameImage(name: string): string | null {
    const ref = nameRefOf(name);
    return ref ? artRoute(ref) : null;
}
