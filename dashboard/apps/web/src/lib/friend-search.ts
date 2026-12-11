/** The friends list's search, as the screen applies it to what it already holds. */

/** Whether a loaded friend matches the search, the way the server reads it. */
export function friendMatches(friend: { name: string; contact: string }, query: string): boolean {
    const needle = query.trim().toLocaleLowerCase();
    return !needle || [friend.name, friend.contact].some((text) => text.toLocaleLowerCase().includes(needle));
}
