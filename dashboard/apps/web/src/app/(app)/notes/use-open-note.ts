"use client";

/**
 * The note in the address, opened without fetching the page again.
 *
 * The page arrives with the note its address named. Every note opened after
 * that is read on its own through `/api/notes/open` - one note and what links
 * to it, never every shelf - and drawn at once from what this tab already read
 * of it when it has any, then read again in the background once that copy is a
 * little old.
 */

import { useEffect, useReducer, useState } from "react";
import { readPoll } from "@/lib/poll-fetch";
import type { OpenedNote } from "@/lib/notes/open-note";

/** How long a note read here is drawn without asking again. */
const FRESH_MS = 30_000;

/** What this tab has read, by note. Bounded: the oldest goes first. */
const read = new Map<string, { note: OpenedNote; at: number }>();
const READ_MAX = 50;

function keep(note: OpenedNote): void {
    read.delete(note.view.id);
    read.set(note.view.id, { note, at: Date.now() });
    while (read.size > READ_MAX) {
        const oldest = read.keys().next().value;
        if (oldest === undefined) break;
        read.delete(oldest);
    }
}

/** What was written into a note here: drawn when it is opened again, before the server says so. */
export function rememberText(noteId: string, title: string, body: string): void {
    const kept = read.get(noteId);
    if (kept) read.set(noteId, { note: { ...kept.note, view: { ...kept.note.view, title, body } }, at: kept.at });
}

/** Gone from what this tab has read: a deleted or archived note. */
export function forgetOpened(noteId: string): void {
    read.delete(noteId);
}

export interface OpenNote {
    readonly current: OpenedNote | null;
    /** Being read, with nothing of it to draw yet. */
    readonly loading: boolean;
    /** Not there, or not this reader's to open. */
    readonly missing: boolean;
    /** The read failed (no answer); `retry` asks again. */
    readonly failed: boolean;
    readonly retry: () => void;
}

/**
 * @param served - the note the page arrived with, if any.
 * @param wanted - the note the address names now.
 * @param skip - the note is only on this device yet (made here): nothing to read.
 */
export function useOpenNote(served: OpenedNote | null, wanted: string | null, skip: boolean): OpenNote {
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    const [missing, setMissing] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!served) return;
        keep(served);
        redraw();
    }, [served]);

    useEffect(() => {
        if (!wanted || skip || served?.view.id === wanted) return;
        const have = read.get(wanted);
        if (have && Date.now() - have.at < FRESH_MS) return;
        const controller = new AbortController();
        setFailed(null);
        readPoll<OpenedNote | null>("/api/notes/open", { id: wanted }, controller.signal).then(
            (note) => {
                if (note) {
                    keep(note);
                    setMissing(null);
                } else {
                    read.delete(wanted);
                    setMissing(wanted);
                }
                redraw();
            },
            () => {
                if (!controller.signal.aborted && !read.has(wanted)) setFailed(wanted);
            }
        );
        return () => controller.abort();
    }, [wanted, skip, served, attempt]);

    const current = !wanted ? null : served?.view.id === wanted ? served : (read.get(wanted)?.note ?? null);
    return {
        current,
        loading: Boolean(wanted) && !skip && !current && missing !== wanted && failed !== wanted,
        missing: Boolean(wanted) && missing === wanted && !current,
        failed: Boolean(wanted) && failed === wanted && !current,
        retry: () => setAttempt((count) => count + 1)
    };
}

/** A note as this screen last had it, saved here: what opening it again draws first. */
export function rememberOpened(note: OpenedNote): void {
    keep(note);
}
