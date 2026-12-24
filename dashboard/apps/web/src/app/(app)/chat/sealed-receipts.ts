/**
 * Where a read mark may go in a sealed conversation (BUG-0102, BUG-0127): up to
 * the last message before the first one this device is still opening - waiting
 * for its key or not opened yet. One that did not open is passed over: it never
 * will by waiting, and would otherwise pin the mark for good. Marks are times, so marking
 * a later message read says every earlier one was seen too, and a row drawn as
 * "Waiting for this message" (or not drawn yet) was not. WhatsApp and Signal
 * send a read receipt only for a message that was decrypted and shown.
 */
export function readableUpTo<T>(held: readonly T[], unread: (message: T) => boolean): T | undefined {
    const blocked = held.findIndex(unread);
    return blocked === -1 ? held[held.length - 1] : held[blocked - 1];
}

/**
 * A row that holds a read mark back: another person's sealed message this
 * device is still opening. One that was tried and did not open (marked
 * `sealedUnopened`, or answered as not opening by `unreadHere`) never will by
 * waiting, so it does not hold the mark on every later message for good.
 */
export function unreadSealed<
    T extends { readonly id: string; readonly authorId: string | null; readonly sealed?: boolean; readonly sealedEditedAt?: string; readonly sealedUnopened?: boolean }
>(viewerId: string | null, unreadHere: (id: string, editedAt?: string) => boolean): (message: T) => boolean {
    return (message) => message.sealed === true && message.sealedUnopened !== true && message.authorId !== viewerId && unreadHere(message.id, message.sealedEditedAt);
}

/**
 * What a sealed row draws in place of its words while it has none (BUG-0126):
 * "waiting" while it is still being opened or waits for its key, "unopened"
 * once this device tried and could not open it (or cannot open sealed rows at
 * all), and null for a row that has its content - an opened message whose body
 * is empty (only files, a poll) is not a waiting one.
 *
 * "noKey" (BUG-0232) is a waiting row on a device that does not hold the
 * account's chat key: nothing will ever arrive for it there by itself, so it
 * says what is missing instead of promising that it is on its way.
 *
 * "stuck" (BUG-0232) is a waiting row on a device that holds the key but has
 * waited past `STUCK_AFTER_MS`: it says why it has not opened and what opens
 * it, instead of a wait that may never end.
 *
 * "insecure" is a waiting row on a page opened at the server's plain http
 * address (`secure-origin.ts`): it can never open there, and opens at the
 * secure address.
 */
export function sealedRowShell(
    message: { readonly sealed?: boolean; readonly body: string; readonly changeWaiting?: boolean; readonly sealedUnopened?: boolean },
    content: unknown,
    active: boolean,
    keyMissingHere = false,
    stuckHere = false,
    insecure = false
): "waiting" | "unopened" | "noKey" | "stuck" | "insecure" | null {
    if (message.sealed !== true || message.body || message.changeWaiting || content) return null;
    if (active && insecure) return "insecure";
    if (message.sealedUnopened || content === null || !active) return "unopened";
    if (keyMissingHere) return "noKey";
    return stuckHere ? "stuck" : "waiting";
}
