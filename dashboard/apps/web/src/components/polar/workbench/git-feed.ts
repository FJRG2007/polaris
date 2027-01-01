"use client";

/** git's status of a session's checkout, read once however many places show
 *  it, and only while one does. */

import type { CheckoutStatus } from "@/lib/agents/checkout-status";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { gitStatus, type StepProblem } from "@/components/agents/sessions/checkout-client";

const READ_MS = 15_000;

export interface GitFeed {
    readonly status: CheckoutStatus | null;
    readonly problem: StepProblem | null;
}

interface Entry {
    value: GitFeed;
    turn: number;
    readonly listeners: Set<() => void>;
    timer: number | undefined;
}

const NOTHING: GitFeed = { status: null, problem: null };
const entries = new Map<string, Entry>();

function entryOf(sessionId: string): Entry {
    let entry = entries.get(sessionId);
    if (!entry)
        entries.set(
            sessionId,
            (entry = { value: NOTHING, turn: 0, listeners: new Set(), timer: undefined })
        );
    return entry;
}

/** Reads it again now, for somebody who just changed it. */
export async function refreshGit(sessionId: string): Promise<void> {
    const entry = entryOf(sessionId);
    const turn = ++entry.turn;
    const answer = await gitStatus(sessionId).catch(() => null);
    if (turn !== entry.turn) return;
    entry.value = answer?.ok
        ? { status: answer.status, problem: null }
        : { status: entry.value.status, problem: answer ? answer.problem : "offline" };
    entry.listeners.forEach((listener) => listener());
}

/** Draws what a step is about to do, until the machine says how it went. */
export function drawGit(
    sessionId: string,
    change: (status: CheckoutStatus) => CheckoutStatus
): void {
    const entry = entryOf(sessionId);
    if (!entry.value.status) return;
    // A read already on its way would put the old state back.
    entry.turn += 1;
    entry.value = { ...entry.value, status: change(entry.value.status) };
    entry.listeners.forEach((listener) => listener());
}

/** `stamp` changes when the agent wrote something. */
export function useGitFeed(sessionId: string, live: boolean, stamp: string): GitFeed {
    const subscribe = useCallback(
        (listener: () => void) => {
            const entry = entryOf(sessionId);
            entry.listeners.add(listener);
            if (live && entry.timer === undefined)
                entry.timer = window.setInterval(() => {
                    if (document.visibilityState === "visible") void refreshGit(sessionId);
                }, READ_MS);
            return () => {
                entry.listeners.delete(listener);
                if (entry.listeners.size > 0) return;
                window.clearInterval(entry.timer);
                entry.timer = undefined;
            };
        },
        [sessionId, live]
    );
    useEffect(() => {
        if (live) void refreshGit(sessionId);
    }, [sessionId, live, stamp]);
    return useSyncExternalStore(
        subscribe,
        () => entries.get(sessionId)?.value ?? NOTHING,
        () => NOTHING
    );
}
