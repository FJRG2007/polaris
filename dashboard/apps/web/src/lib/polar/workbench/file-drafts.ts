/**
 * What was typed in a session's files and is not saved yet. Kept outside the
 * editors, so closing a tab, splitting a pane or reloading the page never loses
 * it, and a file can be saved after its editor is gone.
 *
 * In the session's storage: it outlives a reload and an update, and nothing of
 * somebody's code stays on the computer once the tab is closed.
 */

import { useSyncExternalStore } from "react";
import { readStored, takeStored, writeStored } from "@/lib/polar/stored";

export interface FileDraft {
    /** The whole file, with the line endings it had. */
    readonly text: string;
    /** The version of the file it was typed over. */
    readonly version: string;
}

const PREFIX = "polar.file:";
const LIST = "polar.files";

let drafts: ReadonlyMap<string, FileDraft> | null = null;
/** Files opened to see what changed in them, rather than only their text. */
let changed: ReadonlySet<string> = new Set();
/** Where in a file its editor should go: `turn` tells one ask from the next. */
let goingTo: { readonly key: string; readonly line: number; readonly turn: number } | null = null;
const listeners = new Set<() => void>();
const NONE: ReadonlyMap<string, FileDraft> = new Map();

export const fileKey = (sessionId: string, path: string): string => `${sessionId}:${path}`;

function parsed<T>(text: string | null): T | null {
    try {
        return text ? (JSON.parse(text) as T) : null;
    } catch {
        return null;
    }
}

function all(): ReadonlyMap<string, FileDraft> {
    if (typeof window === "undefined") return NONE;
    if (drafts) return drafts;
    const kept = new Map<string, FileDraft>();
    for (const key of parsed<string[]>(readStored(LIST, "session")) ?? []) {
        const draft = parsed<FileDraft>(readStored(PREFIX + key, "session"));
        if (typeof draft?.text === "string" && typeof draft.version === "string")
            kept.set(key, draft);
    }
    return (drafts = kept);
}

function tell(): void {
    listeners.forEach((listener) => listener());
}

export function draftOf(key: string): FileDraft | null {
    return all().get(key) ?? null;
}

export function setDraft(key: string, draft: FileDraft | null): void {
    const now = all();
    if (!draft && !now.has(key)) return;
    const next = new Map(now);
    if (draft) next.set(key, draft);
    else next.delete(key);
    const listed = draft === null || !now.has(key);
    drafts = next;
    if (draft) writeStored(PREFIX + key, JSON.stringify(draft), "session");
    else takeStored(PREFIX + key, "session");
    if (listed) writeStored(LIST, JSON.stringify([...next.keys()]), "session");
    tell();
}

/** A file, or everything in a folder, that was moved takes its drafts along;
 *  with `to` null it was deleted and they go. */
export function moveDrafts(sessionId: string, from: string, to: string | null): void {
    for (const [key, draft] of all()) {
        const path = key.slice(sessionId.length + 1);
        if (!key.startsWith(`${sessionId}:`) || (path !== from && !path.startsWith(`${from}/`)))
            continue;
        setDraft(key, null);
        if (to !== null) setDraft(fileKey(sessionId, to + path.slice(from.length)), draft);
    }
}

export function showChanges(key: string, on: boolean): void {
    if (changed.has(key) === on) return;
    const next = new Set(changed);
    if (on) next.add(key);
    else next.delete(key);
    changed = next;
    tell();
}

/** Has a file's editor, open or about to be, show a line. */
export function goToLine(key: string, line: number): void {
    goingTo = { key, line, turn: (goingTo?.turn ?? 0) + 1 };
    tell();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useDraft(key: string): FileDraft | null {
    return useSyncExternalStore(
        subscribe,
        () => draftOf(key),
        () => null
    );
}

/** Every file with something unsaved. */
export function useDrafts(): ReadonlyMap<string, FileDraft> {
    return useSyncExternalStore(subscribe, all, () => NONE);
}

export function useLineAsked(key: string): { readonly line: number; readonly turn: number } | null {
    return useSyncExternalStore(
        subscribe,
        () => (goingTo?.key === key ? goingTo : null),
        () => null
    );
}

export function useShowsChanges(key: string): boolean {
    return useSyncExternalStore(
        subscribe,
        () => changed.has(key),
        () => false
    );
}

/** The text as an editor holds it. Only a file whose every line ends the
 *  Windows way is changed for it; one that mixes them is left as it is, so
 *  saving never rewrites a line nobody touched. */
export function forEditor(raw: string): { text: string; crlf: boolean } {
    const crlf = raw.includes("\r\n") && !/(^|[^\r])\n/.test(raw);
    return { text: crlf ? raw.replaceAll("\r\n", "\n") : raw, crlf };
}

export function fromEditor(text: string, crlf: boolean): string {
    return crlf ? text.replaceAll("\n", "\r\n") : text;
}
