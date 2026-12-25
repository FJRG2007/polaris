"use client";

/**
 * The call this device has put on a room's TV.
 *
 * Held outside the call screen because the call outlives it (`call-session`):
 * while the TV plays the sound this device has to stay quiet wherever in Polaris
 * the reader has walked to, and the TV going away has to give the sound back.
 * So the watch over it runs for as long as there is something on the TV.
 */

import { z } from "zod";
import { useSyncExternalStore } from "react";
import type { ShowCommand } from "@/lib/tv/show/shows";
import type { CastSession } from "@/components/cast/cast-panel";

export interface RoomTvState {
    readonly tvs: readonly { keyId: string; name: string }[];
    /** What is on a TV for this call, or null. */
    readonly session: CastSession | null;
    /** A sentence for the reader, from the last thing that did not work. */
    readonly error: string | null;
    readonly busy: boolean;
}

const EMPTY: RoomTvState = { tvs: [], session: null, error: null, busy: false };
const WATCH_MS = 3_000;

const answerSchema = z.object({
    tvs: z.array(z.object({ keyId: z.string(), name: z.string() })),
    session: z.custom<CastSession>().nullable()
});

let state: RoomTvState = EMPTY;
let meeting: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<RoomTvState>): void {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
}

const over = (session: CastSession): boolean =>
    session.state.phase === "ended" || session.state.phase === "failed";

function watch(): void {
    if (timer) clearTimeout(timer);
    timer = state.session ? setTimeout(() => void refreshRoomTv(), WATCH_MS) : null;
}

/** Set by whoever can translate: why a TV dropped the call, in words. */
let failedWords: (session: CastSession) => string | null = () => null;

export function describeLoss(words: typeof failedWords): void {
    failedWords = words;
}

/** Asks which TVs there are and what is on one of them for this call. */
export async function refreshRoomTv(meetingId = meeting): Promise<void> {
    if (!meetingId) return;
    if (meetingId !== meeting) {
        meeting = meetingId;
        set(EMPTY);
    }
    try {
        const response = await fetch(`/api/cast/tv-meeting?meetingId=${meetingId}`, {
            cache: "no-store"
        });
        if (!response.ok) return;
        const answer = answerSchema.safeParse(await response.json());
        if (!answer.success || meeting !== meetingId) return;
        const session = answer.data.session;
        const lost = session && over(session) && state.session?.id === session.id;
        set({
            tvs: answer.data.tvs,
            session: session && !over(session) ? session : null,
            ...(lost ? { error: session.reason ? failedWords(session) : null } : {})
        });
    } catch {
        // Asked again on the next turn.
    } finally {
        watch();
    }
}

async function post(url: string, body: unknown, failed: string): Promise<void> {
    const asked = meeting;
    set({ busy: true, error: null });
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        });
        const answer = (await response.json()) as { session?: CastSession; error?: string };
        if (meeting !== asked) return;
        if (!response.ok || !answer.session) set({ error: answer.error ?? failed });
        else set({ session: over(answer.session) ? null : answer.session });
    } catch {
        set({ error: failed });
    } finally {
        set({ busy: false });
        watch();
    }
}

export function putOnRoomTv(keyId: string, failed: string): Promise<void> {
    return post("/api/cast/tv-meeting", { tv: keyId, meetingId: meeting }, failed);
}

export function controlRoomTv(command: ShowCommand, failed: string): Promise<void> {
    const id = state.session?.id;
    return id ? post(`/api/cast/sessions/${id}`, command, failed) : Promise.resolve();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useRoomTv(): RoomTvState {
    return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** Whether the TV is the one playing the call, so this device should not. */
export function tvPlaysSound(session: CastSession | null): boolean {
    return session?.state.phase === "playing" && session.state.muted === false;
}

export function useTvPlaysSound(): boolean {
    return useSyncExternalStore(subscribe, () => tvPlaysSound(state.session), () => false);
}
