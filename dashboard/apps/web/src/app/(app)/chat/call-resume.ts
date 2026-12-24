"use client";

/**
 * Walking back into the call a reload took you out of.
 *
 * Polaris updating under an open tab offers a reload, and taking that offer
 * while on a call used to hang up: the tab was replaced, the room lost its
 * participant, and the person came back to a dashboard with no call in it and
 * no idea whether the others could still hear them. So the offer was one nobody
 * on a call could accept, which is the worst kind of update prompt - the one
 * people learn to dismiss.
 *
 * So the call is written down on the way out and picked up on the way in. To the
 * person it reads as what it is: the page reloaded, and they are still in the
 * call.
 *
 * Written two ways. The update banner writes one just before it reloads. And the
 * page writes one whenever it is being left while a call is on - but that one
 * is honored only if what follows is a reload of this same page. Somebody
 * pressing F5 mid-call means "refresh", not "hang up", and every other way of
 * reloading (the automatic one after an update, the settings page after one) is
 * the same; whereas navigating away and coming back is a decision to leave, and
 * rejoining then would be a microphone opening itself.
 *
 * A page that comes straight back to the address it left counts as reloaded
 * too, whatever the browser calls the load. After an update the framework
 * replaces the page on its own - a request the old build made fails against
 * the new one, and it recovers by loading the same address afresh - and that
 * load is a plain navigation, not a reload. Both people on a call through an
 * update were dropped that way on 2026-11-20 and had to join again by hand.
 * Nobody leaves a call by loading the page they are on within seconds.
 *
 * So does a full load that lands on another build. A tab still on the old one
 * after a server update gets the screens it goes to as full loads, to an
 * address that is not the one it left - which read as leaving, and took people
 * out of their calls (BUG-0027). So the note says which build wrote it, and it
 * counts only for a load that follows at once: coming back later is returning.
 *
 * Kept in this tab's own storage, which is the exact lifetime wanted: a reload
 * keeps it, closing the tab throws it away, and another tab never sees it. It
 * also outlives nothing else - the note is read once and removed, so a later
 * reload does not walk back into a call that finished an hour ago.
 *
 * The desktop app restarting itself is not a reload: into an update, or for a
 * restart it offered, it starts a new process, and the tab's storage goes with
 * the old one - every call on through a desktop update was lost that way. So in
 * the app the page also hands the app its note while it is on a call
 * (`holdCallForRestart`), and the app writes it down only for a restart it
 * makes itself and hands it back once on the next start
 * (`takeRelaunchedCall`). Quitting the app writes nothing, so opening it again
 * never opens a microphone by itself; an app or a page from before this simply
 * carries nothing, as before.
 */

import type { CallSession } from "./call-hold";
import { takeCarry } from "@/lib/keep-call";
import { documentBuildId } from "@/lib/hard-navigation-guard";
import { desktopBridge, readDesktopRelaunch } from "@/lib/desktop-bridge";

const KEY = "polaris.call.resume";

/**
 * How long a note is worth acting on.
 *
 * A reload is seconds. This is long enough to cover a slow one on a phone and
 * short enough that a tab which was left mid-reload, or restored by a browser
 * hours later, does not put somebody back on a call unasked.
 */
const WINDOW_MS = 90_000;

/** How soon a load counts as the page being replaced: back at the same address,
 *  or on another build. */
const SAME_PAGE_MS = 20_000;

/** Who wrote the note: the update banner, asked to reload, or the page as it was
 *  being left, which only counts when it was being reloaded. */
type Reason = "offered" | "leaving";

interface Note {
    readonly session: CallSession;
    readonly reason?: Reason;
    readonly video: boolean;
    /** Who was on the call. A tab that signed out and back in as somebody else
     *  is not the same person, and their call is not this one's to rejoin. */
    readonly viewerId: string;
    readonly at: number;
    /** The address being left, on a `leaving` note. */
    readonly href?: string;
    /** The build of the page that wrote the note. */
    readonly build?: string;
}

/** Write down the call this tab is on, because it is about to be replaced. */
export function rememberCall(
    session: CallSession,
    video: boolean,
    viewerId: string,
    reason: Reason = "offered"
): void {
    if (typeof window === "undefined") return;
    try {
        if (reason === "leaving" && offeredNote()) return;
        // A full load this tab asked for on purpose (`loadPage`): the call is
        // walked back into wherever it lands, like a reload.
        if (reason === "leaving" && takeCarry()) reason = "offered";
        const note: Note = {
            session,
            video,
            viewerId,
            reason,
            at: Date.now(),
            href: here(),
            build: documentBuildId() ?? undefined
        };
        window.sessionStorage.setItem(KEY, JSON.stringify(note));
    } catch {
        // Storage refused - a browser with it off, or a full quota. The reload
        // still happens; it just does not carry the call.
    }
}

/** Whether the update banner has already written down a call that still counts. */
function offeredNote(): boolean {
    try {
        const note = JSON.parse(
            window.sessionStorage.getItem(KEY) ?? "null"
        ) as Partial<Note> | null;
        return (
            !!note &&
            note.reason !== "leaving" &&
            typeof note.at === "number" &&
            Date.now() - note.at <= WINDOW_MS
        );
    } catch {
        return false;
    }
}

/**
 * The call this tab was on, once.
 *
 * Removed as it is read, whether or not it is used: a note that is left behind
 * is a note that fires on the next reload too.
 */
export function takeRememberedCall(
    viewerId: string
): { session: CallSession; video: boolean } | null {
    const note = takeCallNote(viewerId);
    return note?.kind === "resume" ? { session: note.session, video: note.video } : null;
}

/**
 * What the note says about the call this tab was on: walk back into it, or it
 * was lost - the page was left mid-call by something other than a reload, such
 * as the desktop app moving the window to another address or showing its
 * error screen while Polaris switched builds. A lost call is not rejoined on
 * its own (a microphone must not open itself), but it is said, so nobody sits
 * in a dashboard believing they are still in the call. Null for no note, or a
 * note that is stale or somebody else's.
 */
export function takeCallNote(
    viewerId: string
):
    | { kind: "resume"; session: CallSession; video: boolean }
    | { kind: "lost"; session: CallSession }
    | null {
    if (typeof window === "undefined") return null;
    let raw: string | null = null;
    try {
        raw = window.sessionStorage.getItem(KEY);
        window.sessionStorage.removeItem(KEY);
    } catch {
        return null;
    }
    if (!raw) return null;

    const note = readNote(raw, viewerId);
    if (!note || typeof note.at !== "number" || Date.now() - note.at > WINDOW_MS) return null;
    if (note.reason === "leaving" && !reloaded() && !cameBack(note) && !updatedUnder(note))
        return { kind: "lost", session: note.session };
    return { kind: "resume", session: note.session, video: note.video === true };
}

/** A note as written, when it is one of this viewer's calls. */
function readNote(raw: string, viewerId: string): (Partial<Note> & { session: CallSession }) | null {
    try {
        const note = JSON.parse(raw) as Partial<Note> | null;
        const session = note?.session;
        if (
            !note ||
            !session ||
            typeof session.meetingId !== "string" ||
            typeof session.channelId !== "string"
        )
            return null;
        if (note.viewerId !== viewerId) return null;
        return { ...note, session };
    } catch {
        return null;
    }
}

/** The longest note the desktop app keeps. */
const HELD_MAX = 8192;

/**
 * Hand the desktop app the call this page is on now, or null for none, so a
 * restart the app makes itself carries it. Nothing outside the app, or in one
 * from before it could; the app keeps only the latest, and forgets it with the
 * page.
 */
export function holdCallForRestart(session: CallSession | null, video: boolean, viewerId: string): void {
    const bridge = desktopBridge();
    if (!bridge?.holdCall) return;
    let held: string | null = null;
    if (session) {
        const note: Note = {
            session: { ...session, placedAt: undefined },
            video,
            viewerId,
            reason: "offered",
            at: Date.now()
        };
        held = JSON.stringify(note);
        // Too long to keep is not carried, rather than cut into a note that
        // no longer reads.
        if (held.length > HELD_MAX) held = null;
    }
    void bridge.holdCall(held).catch(() => undefined);
}

/**
 * The call the desktop app carried across a restart it made itself, once:
 * this viewer's, and within the same window as a reload. Null anywhere else,
 * for a start a person made, and in an app from before it could.
 */
export async function takeRelaunchedCall(
    viewerId: string
): Promise<{ session: CallSession; video: boolean } | null> {
    const bridge = desktopBridge();
    if (!bridge?.relaunched) return null;
    let answer: ReturnType<typeof readDesktopRelaunch> = null;
    try {
        answer = readDesktopRelaunch(await bridge.relaunched());
    } catch {
        return null;
    }
    if (!answer?.call) return null;
    const now = Date.now();
    if (now < answer.at || now - answer.at > WINDOW_MS) return null;
    const note = readNote(answer.call, viewerId);
    return note ? { session: note.session, video: note.video === true } : null;
}

/** This page's address, without its fragment. */
function here(): string {
    const at = window.location;
    return at ? `${at.pathname}${at.search}` : "";
}

/** Whether the page that wrote a `leaving` note was loaded again, at once. */
function cameBack(note: Partial<Note>): boolean {
    return (
        typeof note.href === "string" &&
        note.href !== "" &&
        note.href === here() &&
        typeof note.at === "number" &&
        Date.now() - note.at <= SAME_PAGE_MS
    );
}

/** Whether this page is on another build than the one that wrote the note, at
 *  once: the load between them was the update replacing the page. */
function updatedUnder(note: Partial<Note>): boolean {
    const build = documentBuildId();
    return (
        typeof note.build === "string" &&
        build !== null &&
        note.build !== build &&
        typeof note.at === "number" &&
        Date.now() - note.at <= SAME_PAGE_MS
    );
}

/** Whether this page was loaded by reloading itself. */
function reloaded(): boolean {
    try {
        const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
        return entry?.type === "reload";
    } catch {
        return false;
    }
}
