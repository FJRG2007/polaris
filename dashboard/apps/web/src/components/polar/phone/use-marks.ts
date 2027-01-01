"use client";

/**
 * The marks, shared by everything on the page: drawn from the last copy at
 * once, read again when the screen comes back, changed before the server
 * answers and put back when it refuses.
 */

import * as model from "@/lib/polar/phone/marks";
import { useEffect, useSyncExternalStore } from "react";
import { readStored, writeStored } from "@/lib/polar/stored";

const CACHE_KEY = "polar.marks.v1";
const ROUTE = "/api/polar/marks";

let marks: model.Marks = {};
let loaded = false;
/** How many answers from the server were taken. */
let reads = 0;
/** Changes sent and not yet answered: a read in between must not undo them. */
let sending = 0;
const listeners = new Set<() => void>();

function set(next: model.Marks): void {
    marks = next;
    writeStored(CACHE_KEY, JSON.stringify(Object.values(next)), "session");
    listeners.forEach((listener) => listener());
}

function index(list: readonly model.ItemMark[]): model.Marks {
    return Object.fromEntries(list.map((each) => [model.markKey(each.kind, each.id), each]));
}

async function load(): Promise<void> {
    const response = await fetch(ROUTE).catch(() => null);
    if (!response?.ok || sending > 0) return;
    const body = (await response.json().catch(() => null)) as { marks?: model.ItemMark[] } | null;
    if (!Array.isArray(body?.marks) || sending > 0) return;
    reads += 1;
    set(index(body.marks));
}

function apply(list: readonly model.ItemMark[]): void {
    const next = { ...marks };
    for (const each of list) {
        const key = model.markKey(each.kind, each.id);
        if (model.isEmptyMark(each)) delete next[key];
        else next[key] = each;
    }
    set(next);
}

/** False when the server did not take them; they are then as they were. */
export async function saveMarks(changed: readonly model.ItemMark[]): Promise<boolean> {
    if (changed.length === 0) return true;
    const before = changed.map((each) => model.markOf(marks, each.kind, each.id));
    apply(changed);
    sending += 1;
    let ok = true;
    for (let from = 0; ok && from < changed.length; from += model.MARKS_WRITE) {
        const response = await fetch(ROUTE, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ marks: changed.slice(from, from + model.MARKS_WRITE) })
        }).catch(() => null);
        ok = Boolean(response?.ok);
    }
    sending -= 1;
    if (!ok) apply(before);
    return ok;
}

/** Changes some fields of one item's mark. */
export function setMark(kind: model.MarkKind, id: string, change: Partial<model.ItemMark>): Promise<boolean> {
    return saveMarks([{ ...model.markOf(marks, kind, id), ...change }]);
}

export function currentMarks(): model.Marks {
    return marks;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const NONE: model.Marks = {};

/** Goes up with each read, for what has to look again at a fresh copy. Not
 *  with a change made here, so a refused one is not tried over and over. */
export function useMarksRead(): number {
    return useSyncExternalStore(subscribe, () => reads, () => 0);
}

export function useMarks(): model.Marks {
    useEffect(() => {
        if (!loaded) {
            loaded = true;
            try {
                const kept = JSON.parse(readStored(CACHE_KEY, "session") ?? "[]") as model.ItemMark[];
                if (kept.length > 0) set(index(kept));
            } catch {
                // A copy from another build: the read replaces it.
            }
            void load();
        }
        const back = () => {
            if (document.visibilityState === "visible") void load();
        };
        document.addEventListener("visibilitychange", back);
        return () => document.removeEventListener("visibilitychange", back);
    }, []);
    return useSyncExternalStore(subscribe, () => marks, () => NONE);
}
