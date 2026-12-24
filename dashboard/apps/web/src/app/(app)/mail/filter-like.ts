/**
 * Where "Filter messages like this" leads: the filters screen, opened on this
 * mailbox with a filter already written from this message - its sender, and a
 * subject of the same shape (see `mailSubjectShape`). The sender's name comes
 * along to name the filter and to offer a condition on the name instead.
 *
 * A module of its own so every menu that offers it (the conversation's, a
 * row's, a sender's chip) links the same way without pulling in a reader.
 */
export function filterLikeHref(
    accountId: string,
    sender: string,
    subject: string,
    senderName = ""
): string {
    const query = new URLSearchParams({ account: accountId });
    if (sender) query.set("from", sender);
    if (senderName.trim()) query.set("name", senderName.trim());
    if (subject.trim()) query.set("similar", subject.trim());
    return `/mail/settings/rules?${query.toString()}`;
}
