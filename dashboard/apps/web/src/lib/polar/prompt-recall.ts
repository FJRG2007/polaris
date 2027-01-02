/**
 * Arrow up brings back what was sent before, as a shell does: from an empty box
 * the newest, then older ones; arrow down walks back and empties the box past
 * the newest. Editing a recalled message leaves the walk.
 */
export interface Recall {
    /** Where the walk is in the history, or null once past the newest. */
    readonly at: number | null;
    readonly value: string;
}

export function recallPrompt(
    /** What was sent, oldest first. */
    sent: readonly string[],
    value: string,
    at: number | null,
    step: "older" | "newer"
): Recall | null {
    const walking = at !== null && sent[at] === value;
    if (step === "older") {
        if (walking) return at > 0 ? { at: at - 1, value: sent[at - 1]! } : null;
        if (value.trim() || sent.length === 0) return null;
        return { at: sent.length - 1, value: sent[sent.length - 1]! };
    }
    if (!walking) return null;
    return at + 1 < sent.length ? { at: at + 1, value: sent[at + 1]! } : { at: null, value: "" };
}
