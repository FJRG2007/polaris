"use client";

/**
 * Every change to a note drawn the moment it is asked for.
 *
 * A write made here is laid over the tree at once (`shelvesAsShown`) and sent
 * in the background; the screen never waits on the answer and never fetches the
 * page again for it. Refused, the write is taken back off and the reason is
 * shown where it happened. Kept on the device because Polaris could not be
 * reached, it is drawn from there with its waiting mark, as before.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppWrite } from "@/lib/offline/app-writes";
import { newClientKey } from "@/lib/offline/outbox";
import type { ShelfData } from "./note-tree";
import { shelvesAsShown } from "./offline-tree";
import { NOTE_CREATE, NOTE_DELETE, NOTE_MOVE, NOTE_UPDATE, writeNote, type NoteWriteResult } from "./offline-writes";

export type NoteWriteKind = typeof NOTE_CREATE | typeof NOTE_MOVE | typeof NOTE_UPDATE | typeof NOTE_DELETE;

interface Sent {
    readonly entry: AppWrite;
    /** The server took it (or the device kept it); still drawn until the page has it. */
    readonly settled: boolean;
}

export interface OptimisticNotes {
    readonly shelves: ShelfData[];
    /** What this page sent, on its way or taken: laid over the open note too. */
    readonly sent: readonly AppWrite[];
    /** Whether a create of this note is still on its way: nothing is saved into it until it lands. */
    readonly creating: (noteId: string) => boolean;
    /** Send a write, drawn at once. Answers what the server said, or null when it refused (`onError` was told). */
    readonly send: (kind: NoteWriteKind, payload: Record<string, unknown>) => Promise<NoteWriteResult | null>;
}

export function useOptimisticNotes(
    served: readonly ShelfData[],
    kept: readonly AppWrite[],
    onError: (message: string) => void
): OptimisticNotes {
    const [sent, setSent] = useState<readonly Sent[]>([]);
    // A page fetched again from the server has every write it took.
    useEffect(() => setSent((list) => list.filter((item) => !item.settled)), [served]);

    const entries = useMemo(() => sent.map((item) => item.entry), [sent]);
    const shelves = useMemo(() => shelvesAsShown(served, kept, entries), [served, kept, entries]);

    const send = useCallback(
        async (kind: NoteWriteKind, payload: Record<string, unknown>) => {
            const input = kind === NOTE_CREATE && typeof payload.id !== "string" ? { ...payload, id: newClientKey() } : payload;
            const entry: AppWrite = {
                key: newClientKey(),
                kind,
                target: String(kind === NOTE_CREATE ? input.id : input.noteId),
                payload: input,
                state: "pending",
                attempts: 0,
                createdAt: new Date().toISOString()
            };
            setSent((list) => [...list, { entry, settled: false }]);
            let failed = "";
            const result = await writeNote(kind, input, (message) => {
                failed = message;
            });
            if (result && !result.error) {
                setSent((list) => list.map((item) => (item.entry.key === entry.key ? { ...item, settled: true } : item)));
                return result;
            }
            setSent((list) => list.filter((item) => item.entry.key !== entry.key));
            onError(result?.error || failed);
            return null;
        },
        [onError]
    );

    const creating = useCallback(
        (noteId: string) => sent.some((item) => !item.settled && item.entry.kind === NOTE_CREATE && item.entry.target === noteId),
        [sent]
    );

    return { shelves, sent: entries, creating, send };
}
