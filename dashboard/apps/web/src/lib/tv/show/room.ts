/**
 * A call held on a meeting room's TV.
 *
 * The TV is not a second person in the call: the phone (or computer) that put it
 * there keeps the seat, with its microphone, camera and controls, and the TV
 * takes a receive-only connection to the same room under an identity of its own
 * that is nobody's seat. This is what both sides have to agree on about that.
 *
 * Client-safe.
 */

/** `~` sorts after every seat id, so a TV never leads the call's key exchange
 *  while anybody is there to (`lib/chat/call-e2ee`, `keyLeader`). */
const TV_IDENTITY = "~tv-";

export const tvIdentity = (showId: string): string => `${TV_IDENTITY}${showId}`;

/** Whether an identity on the call server is a room's TV rather than a person. */
export const isTvIdentity = (identity: string): boolean => identity.startsWith(TV_IDENTITY);

/** `auto` gives a shared screen the big place while there is one; `grid` keeps
 *  everybody the same size; `screen` shows the shared screen alone. */
export const ROOM_LAYOUTS = ["auto", "grid", "screen"] as const;
export type RoomLayout = (typeof ROOM_LAYOUTS)[number];

export function nextLayout(layout: RoomLayout, by: 1 | -1 = 1): RoomLayout {
    const at = ROOM_LAYOUTS.indexOf(layout) + by;
    return ROOM_LAYOUTS[(at + ROOM_LAYOUTS.length) % ROOM_LAYOUTS.length]!;
}

/** What is drawn: with nothing shared there is only the grid. */
export function stageFor(layout: RoomLayout, sharing: boolean): "grid" | "stage" | "screen" {
    if (!sharing || layout === "grid") return "grid";
    return layout === "screen" ? "screen" : "stage";
}

/** Columns for a grid of this many tiles on a wide screen. */
export function gridColumns(tiles: number): number {
    return Math.max(1, Math.ceil(Math.sqrt(tiles)));
}
