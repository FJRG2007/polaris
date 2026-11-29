/**
 * Where a read mark may go in a sealed conversation (BUG-0102): up to the last
 * message before the first one still waiting for its key on this device. Marks
 * are times, so marking a later message read says every earlier one was seen
 * too - and one that drew as "Waiting for this message" was not. WhatsApp and
 * Signal send a read receipt only for a message that was decrypted and shown.
 */
export function readableUpTo<T extends { readonly id: string; readonly sealed?: boolean; readonly sealedEditedAt?: string }>(
    held: readonly T[],
    waiting: (id: string, editedAt?: string) => boolean
): T | undefined {
    const blocked = held.findIndex((message) => message.sealed === true && waiting(message.id, message.sealedEditedAt));
    return blocked === -1 ? held[held.length - 1] : held[blocked - 1];
}
