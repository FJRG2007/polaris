/**
 * What is typed and not yet sent, kept in this browser so that a reload, an
 * update or a closed tab does not lose it. It goes once the box is emptied.
 */

import { useEffect, useRef } from "react";
import { readStored, takeStored, writeStored } from "@/lib/polar/stored";

const PREFIX = "polar.draft.";
/** A pasted log is not worth filling the browser's storage with. */
const MOST = 50_000;

/** Keeps words for a chat that is not on screen, unless it already holds some. */
export function keepDraftOf(threadId: string, words: string): void {
    const key = `${PREFIX}chat:${threadId}`;
    if (words && !readStored(key)) writeStored(key, words.slice(0, MOST));
}

export function useKeptDraft(
    /** Which box it is; null keeps nothing. */
    key: string | null,
    value: string,
    set: (value: string) => void
): void {
    const latest = useRef(value);
    latest.current = value;
    const owner = useRef(key);
    /** Whether this box has had words under its key, so only those are removed. */
    const had = useRef(false);

    useEffect(() => {
        if (!key || latest.current) return;
        const stored = readStored(PREFIX + key);
        if (stored) set(stored);
        // Read once for each box: `set` is not the box changing.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    useEffect(() => {
        // The box just became another one: these words are the last one's.
        if (owner.current !== key) {
            if (owner.current && had.current && !value) takeStored(PREFIX + owner.current);
            owner.current = key;
            had.current = false;
            return;
        }
        if (!key) return;
        if (value) {
            writeStored(PREFIX + key, value.slice(0, MOST));
            had.current = true;
        } else if (had.current) {
            takeStored(PREFIX + key);
            had.current = false;
        }
    }, [key, value]);
}
