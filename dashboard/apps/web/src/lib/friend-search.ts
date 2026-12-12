/** The friends list's search, as the screen applies it to what it already holds. */

/**
 * Whether a loaded friend matches the search, the way the server reads it:
 * the name and the handle, never an address shown as the contact line.
 */
export function friendMatches(friend: { name: string; contact: string }, query: string): boolean {
    const needle = query.trim().toLocaleLowerCase();
    const handle = friend.contact.startsWith("@") ? friend.contact.slice(1) : "";
    return (
        !needle || [friend.name, handle].some((text) => text.toLocaleLowerCase().includes(needle))
    );
}
