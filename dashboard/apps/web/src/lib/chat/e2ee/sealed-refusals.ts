/**
 * Why a sealed send or edit was refused on this page, kept with the outbox
 * entry and said on screen (`refusal-words.ts`). The server's refusals come in
 * the reader's language already (`MlsRequestError.text`: slow mode, a mute, a
 * file limit); the two this page makes itself are kept as marks and said by
 * the screen in the reader's language.
 */

import { INSECURE_ORIGIN_REASON, isInsecureOrigin } from "./secure-origin";

/**
 * The name of the error an edit fails with when the version it replaces does
 * not open on this device: sealing the new words alone would drop the files
 * and the forum title the message carries for everybody, so it is refused.
 */
export const EDIT_UNOPENED = "SealedEditUnopened";

/** The mark an outbox entry is kept with for that refusal. */
export const EDIT_UNOPENED_REASON = "polaris:edit-unopened";

/**
 * The name of the error an edit waits with while the version it replaces is
 * still waiting for its key here: kept in the outbox and tried again, never
 * sent without what the message carries.
 */
export const EDIT_WAITING = "SealedEditWaiting";

export function editUnopenedError(): Error {
    return Object.assign(new Error("the version this edit replaces does not open on this device"), { name: EDIT_UNOPENED });
}

export function editWaitingError(): Error {
    return Object.assign(new Error("the version this edit replaces is still waiting for its key"), { name: EDIT_WAITING });
}

/** What a refused sealed send or edit is kept with: the server's words, one of this page's marks, or empty. */
export function refusalOf(caught: unknown): string {
    if (isInsecureOrigin(caught)) return INSECURE_ORIGIN_REASON;
    if ((caught as { name?: unknown } | null)?.name === EDIT_UNOPENED) return EDIT_UNOPENED_REASON;
    const text = (caught as { text?: unknown } | null)?.text;
    return typeof text === "string" ? text : "";
}
