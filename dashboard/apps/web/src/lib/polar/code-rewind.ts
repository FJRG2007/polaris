/**
 * "Rewind" on a message of a Polar Code thread: the files go back to how they
 * were before that message's turn. The thread names the turn by its prompt -
 * a short hash of its text, and which occurrence it is counting from the
 * newest - since it cannot know the agent's checkpoint numbers. The agent
 * finds the checkpoint whose prompt matches (`/rewind #<ref> code`); a prompt
 * it no longer holds is reported, never guessed at. Pure and client-safe.
 */

const REF = /^#([0-9a-f]{8})(?:\.([1-9]\d{0,2}))?$/;

/** FNV-1a over the prompt with its whitespace folded, as 8 hex digits. */
export function promptHash(prompt: string): string {
    const text = prompt.replace(/\s+/g, " ").trim();
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
}

/** The ref of a prompt: `nth` counts the same prompt from the newest, from 1. */
export function rewindRef(prompt: string, nth = 1): string {
    return nth > 1 ? `#${promptHash(prompt)}.${nth}` : `#${promptHash(prompt)}`;
}

/** Whether a `/rewind` argument is a ref rather than a number. */
export function isRewindRef(arg: string): boolean {
    return REF.test(arg);
}

/** The index of the checkpoint `ref` names among `prompts` (oldest first),
 *  or null when none matches. */
export function findRewindPoint(prompts: readonly string[], ref: string): number | null {
    const match = REF.exec(ref);
    if (!match) return null;
    const nth = Number(match[2] ?? 1);
    let seen = 0;
    for (let index = prompts.length - 1; index >= 0; index--) {
        if (promptHash(prompts[index]!) !== match[1]) continue;
        seen += 1;
        if (seen === nth) return index;
    }
    return null;
}

/** The command the thread sends to Polaris's own agent to rewind before
 *  `prompt`: its files, its conversation, or both. */
export function rewindCommand(
    prompt: string,
    nth = 1,
    what: "code" | "conversation" | "both" = "code"
): string {
    return `/rewind ${rewindRef(prompt, nth)} ${what}`;
}

/** Characters of a prompt a files snapshot keeps as its label. */
export const TURN_LABEL_CHARS = 160;

const label = (text: string): string =>
    text.replace(/\s+/g, " ").trim().slice(0, TURN_LABEL_CHARS);

/**
 * The files snapshot taken before `prompt`, among `turns` newest first: `nth`
 * counts the same prompt from the newest, from 1. Null when none is kept, so a
 * turn is never guessed at. A prompt sent after an undo reached the transcript
 * behind Polaris's note, which the snapshot's label does not carry.
 */
export function rewindTurnId(
    turns: readonly { readonly id: string; readonly label: string }[],
    prompt: string,
    nth = 1
): string | null {
    const note = "Treat that message and everything after it as undone.]";
    const at = prompt.startsWith("[Polaris: ") ? prompt.indexOf(note) : -1;
    const wanted = label(at < 0 ? prompt : prompt.slice(at + note.length));
    if (!wanted) return null;
    return turns.filter((turn) => label(turn.label) === wanted)[nth - 1]?.id ?? null;
}
