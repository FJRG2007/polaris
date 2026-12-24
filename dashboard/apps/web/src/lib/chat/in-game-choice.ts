/**
 * Which Chat messages an account sees inside the game it is playing on, as the
 * notification toggles show it (one per kind of message) and as
 * `User.inGameMessages` stores it.
 *
 * The column predates the toggles, so its words are kept: null and "all" are
 * both kinds, "auto" direct messages only, "off" neither. "rooms" is the one
 * the toggles added: channels and large groups without direct messages.
 */

/** The largest group counted with direct messages. Past it a group is a room
 *  people talk in rather than somebody writing to you. */
export const SMALL_GROUP_SIZE = 10;

/** The kinds of Chat message a delivery channel can be switched on for:
 *  direct messages with small groups, and channels with large groups. */
export const MESSAGE_ROWS = ["chat.direct", "chat.rooms"] as const;

export type MessageRow = (typeof MESSAGE_ROWS)[number];

/** The stored values under which each kind is on, besides never having chosen. */
export const STORED_WITH_ROW: Record<MessageRow, readonly string[]> = {
    "chat.direct": ["all", "auto"],
    "chat.rooms": ["all", "rooms"]
};

/** The kinds switched on by a stored value; null, or anything this version does
 *  not know, is the default, which is both. */
export function messageRowsOf(stored: string | null | undefined): MessageRow[] {
    if (stored === "off") return [];
    if (stored === "auto") return ["chat.direct"];
    if (stored === "rooms") return ["chat.rooms"];
    return [...MESSAGE_ROWS];
}

/** The word the column keeps for the kinds switched on. */
export function storedMessageRows(rows: readonly string[]): string {
    const direct = rows.includes("chat.direct");
    const rooms = rows.includes("chat.rooms");
    if (direct && rooms) return "all";
    if (direct) return "auto";
    return rooms ? "rooms" : "off";
}
