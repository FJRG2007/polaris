/** The friends list's search, as the screen applies it to what it already holds. */

/**
 * Whether a loaded friend matches the search, the way the server reads it:
 * the name, the handle and the nickname this account gave them, never an
 * address shown as the contact line.
 */
export function friendMatches(
    friend: { name: string; contact: string; nickname?: string },
    query: string
): boolean {
    const needle = query.trim().toLocaleLowerCase();
    const handle = friend.contact.startsWith("@") ? friend.contact.slice(1) : "";
    return (
        !needle ||
        [friend.name, handle, friend.nickname ?? ""].some((text) =>
            text.toLocaleLowerCase().includes(needle)
        )
    );
}
