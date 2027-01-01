/**
 * The commit message being written on a session's checkout. Kept outside the
 * Git panel, as file drafts are, so looking at another view or tab and a reload
 * never lose it. In the session's storage, for the same reason as those.
 */

import { z } from "zod";
import { useSyncExternalStore } from "react";
import { readStored, takeStored, writeStored } from "@/lib/polar/stored";

const draftSchema = z.object({
    message: z.string().max(10_000),
    /** Goes into the commit before instead of a new one. */
    amend: z.boolean()
});
export type CommitDraft = z.infer<typeof draftSchema>;

const PREFIX = "polar.commit:";
const EMPTY: CommitDraft = { message: "", amend: false };

const drafts = new Map<string, CommitDraft>();
const listeners = new Set<() => void>();

export function commitDraft(sessionId: string): CommitDraft {
    const known = drafts.get(sessionId);
    if (known) return known;
    let kept: unknown = null;
    try {
        kept = JSON.parse(readStored(PREFIX + sessionId, "session") ?? "null");
    } catch {
        // Not one of ours: read as nothing written.
    }
    const draft = draftSchema.safeParse(kept).data ?? EMPTY;
    drafts.set(sessionId, draft);
    return draft;
}

export function writeCommitDraft(sessionId: string, change: Partial<CommitDraft>): void {
    const draft = { ...commitDraft(sessionId), ...change };
    drafts.set(sessionId, draft);
    if (draft.message || draft.amend)
        writeStored(PREFIX + sessionId, JSON.stringify(draft), "session");
    else takeStored(PREFIX + sessionId, "session");
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useCommitDraft(sessionId: string): CommitDraft {
    return useSyncExternalStore(
        subscribe,
        () => commitDraft(sessionId),
        () => EMPTY
    );
}
