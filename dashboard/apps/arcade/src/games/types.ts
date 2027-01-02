import type { LucideIcon } from "lucide-react";
import type { LiveKind } from "../lib/live/types";
import type { PartyKind } from "../lib/party/schema";

/** What kind of game it is, for the library's filters. */
export type Genre = "board" | "strategy" | "quiz" | "cards" | "open-world" | "action";

export const GENRES: readonly Genre[] = ["board", "strategy", "quiz", "cards", "action", "open-world"];

export interface GameDefinition {
    /** Its folder, its asset directory and its key in the messages. */
    readonly id: string;
    readonly icon: LucideIcon;
    /** Whether people in a call can play it together. */
    readonly multiplayer: boolean;
    /** Whether one person can play it alone, against the computer or on their own. */
    readonly solo: boolean;
    readonly genres: readonly Genre[];
    /**
     * A party game: the app's own screens (`screens/party`) rather than a page
     * in a frame, played on a shared screen with phones, online, on one device
     * or against the computer.
     */
    readonly party?: PartyKind;
    /** A real-time game: the app's own screens (`screens/live`). */
    readonly live?: LiveKind;
    /**
     * Rooms: opened from the game's own page and joined by a code, an invite
     * or the public list, and how many may play in one. Declaring it is all a
     * game does to have them; a game without it shows nothing of rooms.
     */
    readonly rooms?: { readonly maxPlayers: number };
    /**
     * A head-to-head duel: somebody who drops has a short window to come back,
     * no computer plays for them, and then they lose by forfeit. A game without
     * it is casual (see `lib/party/presence`).
     */
    readonly competitive?: boolean;
    /**
     * Its cover for the library: an image file in the game's own folder
     * (`game/<id>/`), shown 16:9. A game without one shows a placeholder card.
     */
    readonly cover?: string;
}
