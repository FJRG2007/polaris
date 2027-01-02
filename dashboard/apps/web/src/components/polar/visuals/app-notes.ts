/**
 * What the connector pages drawn in this tab last left for the model, by the
 * tool call each belongs to. Kept outside the cards: one scrolled away still
 * shows the person's choices, and the next message carries them.
 */

import { APP_NOTES_MOST, type AppNote } from "@/lib/polar/connectors/app-shared";

const notes = new Map<string, AppNote>();
/** Calls remembered at once, oldest out first. */
const KEPT_MOST = 200;

/** The newest word of one page; an empty one forgets it. */
export function setAppNote(callId: string, note: AppNote): void {
    notes.delete(callId);
    if (!note.text.trim()) return;
    notes.set(callId, note);
    const oldest = notes.keys().next().value;
    if (notes.size > KEPT_MOST && oldest !== undefined) notes.delete(oldest);
}

/** The notes of the pages in these messages, the newest ones, to send with the next. */
export function appNotesOf(messages: readonly { parts: readonly unknown[] }[]): AppNote[] {
    return messages
        .flatMap((message) => message.parts)
        .flatMap((part) => {
            const note = notes.get((part as { toolCallId?: string })?.toolCallId ?? "");
            return note ? [note] : [];
        })
        .slice(-APP_NOTES_MOST);
}
