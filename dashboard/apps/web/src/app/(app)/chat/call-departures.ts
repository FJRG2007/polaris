"use client";

/**
 * The calls this browser just walked out of, so nothing on screen draws the
 * reader still sitting in them.
 *
 * Every list of who is in a voice room outside the call - the rail, the members
 * column, the preview over a channel, a room linked in a message - is a copy of
 * what the server last said. Hanging up unmounted the call and drew those lists
 * in its place, and for the moment until the leave came back round as a frame
 * they still held the reader: their own face, in the call they had just left.
 * Discord takes you out the moment you press the button.
 *
 * So leaving is written down here in the same update that ends the call view,
 * and every one of those lists drops the reader from that room while the note
 * stands. It stands for a short while rather than until the server agrees,
 * because a snapshot read before the leave can land after a fresh one - a slow
 * poll, a reconnect - and must not put the reader back. A server that already
 * dropped them makes the note a no-op. If the seat could not be given back the
 * note is withdrawn, and whatever the server says is drawn again.
 */

import { useSyncExternalStore } from "react";

/** How long a departure outlasts the press. Longer than a poll of the rooms
 *  (`VOICE_POLL_MS`) and a frame's round trip, so every list has been read
 *  again by the time it lapses. */
export const DEPARTURE_HOLD_MS = 20_000;

/** One account that left one call, from this browser. */
export interface Departure {
    readonly meetingId: string;
    readonly channelId: string;
    readonly userId: string;
    readonly at: number;
}

const NONE: readonly Departure[] = [];
let departures: readonly Departure[] = NONE;
const listeners = new Set<() => void>();
let sweep: ReturnType<typeof setTimeout> | null = null;

function publish(next: readonly Departure[]): void {
    if (next === departures) return;
    departures = next.length === 0 ? NONE : next;
    for (const listener of listeners) listener();
}

/** Drop the departures that have lapsed, and come back for the next one. */
function prune(now = Date.now()): void {
    sweep = null;
    const kept = departures.filter((gone) => gone.at + DEPARTURE_HOLD_MS > now);
    publish(kept.length === departures.length ? departures : kept);
    const next = kept.reduce((soonest, gone) => Math.min(soonest, gone.at), Infinity);
    if (next !== Infinity) sweep = setTimeout(() => prune(), next + DEPARTURE_HOLD_MS - now + 1);
}

/**
 * The reader left this call. Replaces an earlier note for the same room, so a
 * second leave restarts the hold rather than stacking.
 */
export function markLeft(
    call: { readonly meetingId: string; readonly channelId: string },
    userId: string,
    now = Date.now()
): void {
    if (!userId) return;
    publish([
        ...departures.filter(
            (gone) => !(gone.channelId === call.channelId && gone.userId === userId)
        ),
        { meetingId: call.meetingId, channelId: call.channelId, userId, at: now }
    ]);
    if (!sweep) sweep = setTimeout(() => prune(), DEPARTURE_HOLD_MS + 1);
}

/** The reader is back in this room, so they are drawn in it again. */
export function clearLeft(channelId: string, userId: string): void {
    publish(departures.filter((gone) => !(gone.channelId === channelId && gone.userId === userId)));
}

/** The seat in this call could not be given back, so the reader is still in it
 *  as far as the server knows - and is drawn that way again. */
export function restoreLeft(meetingId: string): void {
    publish(departures.filter((gone) => gone.meetingId !== meetingId));
}

/** Everything noted, for a test to start from nothing. */
export function resetDepartures(): void {
    if (sweep) clearTimeout(sweep);
    sweep = null;
    publish(NONE);
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** The departures standing now. */
export function currentDepartures(): readonly Departure[] {
    return departures;
}

/** The same, redrawn whenever one is noted or lapses. */
export function useDepartures(): readonly Departure[] {
    return useSyncExternalStore(subscribe, currentDepartures, () => NONE);
}

/**
 * Who is in a room, without anybody who just left it from here. The same array
 * when nobody was taken out, so a memo keyed on it does not redraw.
 */
export function withoutDeparted<T extends { readonly userId: string | null }>(
    channelId: string,
    people: readonly T[],
    gone: readonly Departure[],
    now = Date.now()
): readonly T[] {
    if (gone.length === 0 || people.length === 0) return people;
    const left = new Set(
        gone
            .filter((entry) => entry.channelId === channelId && entry.at + DEPARTURE_HOLD_MS > now)
            .map((entry) => entry.userId)
    );
    if (left.size === 0) return people;
    const kept = people.filter((person) => !person.userId || !left.has(person.userId));
    return kept.length === people.length ? people : kept;
}

/**
 * A channel's live call, as its own screen holds it, without anybody who just
 * left it from here - their face and their place in the count. Null once that
 * leaves nobody, which is what the screen draws for a call that is over.
 */
export function liveWithoutDeparted<
    T extends { readonly count: number; readonly people: readonly { readonly userId: string | null }[] }
>(channelId: string, live: T | null, gone: readonly Departure[], now = Date.now()): T | null {
    if (!live) return live;
    const people = withoutDeparted(channelId, live.people, gone, now);
    if (people === live.people) return live;
    // The count can come from a frame that already left the reader out while
    // the faces are an older read that still has them, so it never drops below
    // the faces that are left.
    const count = Math.max(people.length, live.count - (live.people.length - people.length));
    return count === 0 && people.length === 0 ? null : { ...live, count, people };
}

/** The same, over every room at once, keyed by channel. */
export function roomsWithoutDeparted<T extends { readonly userId: string | null }>(
    rooms: Readonly<Record<string, readonly T[]>>,
    gone: readonly Departure[],
    now = Date.now()
): Record<string, T[]> {
    if (gone.length === 0) return rooms as Record<string, T[]>;
    let changed = false;
    const kept: Record<string, T[]> = {};
    for (const [channelId, people] of Object.entries(rooms)) {
        const shown = withoutDeparted(channelId, people, gone, now);
        if (shown !== people) changed = true;
        kept[channelId] = shown as T[];
    }
    return changed ? kept : (rooms as Record<string, T[]>);
}
