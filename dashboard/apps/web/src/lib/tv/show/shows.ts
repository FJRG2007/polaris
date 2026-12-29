/**
 * What is being shown on connected Polaris TVs right now.
 *
 * A show is one thing on one TV, owned by the person who sent it. Its content's
 * `kind` says what the TV's page does with it: a file, a shared screen, a
 * call the sender is in (`./room`), or a game of the Games app, all over the same lifecycle: waiting for the
 * TV, open on it, ended.
 *
 * Shows live in this process, like casts (`lib/cast/cast-service`): a restart
 * ends them, and the TV's page closes on its next check-in. One live show per TV
 * and a handful per person, so the map stays small whatever the instance's size.
 *
 * Pure but for the sweep timer: the clock comes in as an argument, and who may
 * do what is the caller's to check (`lib/tv/show/service`).
 */

import { randomUUID } from "node:crypto";
import type { RoomLayout } from "./room";
import type { CastSource } from "@/lib/cast/grant";
import {
    allowedCommands,
    initialCastState,
    isOver,
    reduceCast,
    seekTarget,
    type CastCommand,
    type CastState
} from "@/lib/cast/cast-session";

export type ShowMedia = "image" | "video" | "audio" | "pdf" | "slides";

/** Where a shown file's bytes come from: anything a cast can read, or a file sent from a device. */
export type ShowSource =
    | CastSource
    | { readonly kind: "upload"; readonly id: string }
    /** A presentation made in Polaris. */
    | { readonly kind: "office"; readonly documentId: string };

export type ShowContent =
    | { readonly kind: "file"; readonly media: ShowMedia; readonly source: ShowSource }
    | { readonly kind: "screen" }
    | { readonly kind: "meeting"; readonly meetingId: string }
    | {
          readonly kind: "game";
          readonly gameId: string;
          /** The party match the TV hosts, with the host's token; null for a game in a frame. */
          readonly match: GameMatch | null;
      };
export type ShowKind = ShowContent["kind"];

export interface GameMatch {
    readonly code: string;
    readonly token: string;
}

export type ShowCommandName = CastCommand | "next" | "previous" | "goto" | "layout";

export type ShowCommand =
    | { readonly command: "play" | "pause" | "stop" | "next" | "previous" }
    | { readonly command: "seek"; readonly to: number }
    /** Straight to one slide, counted from 1. */
    | { readonly command: "goto"; readonly page: number }
    | { readonly command: "volume"; readonly level: number }
    | { readonly command: "mute"; readonly muted: boolean }
    | { readonly command: "layout"; readonly layout: RoomLayout };

/** Why a show that did not finish by itself ended. */
export type ShowReason =
    | "notOpened"
    /** Not opened, and Polaris has no way to switch this TV on or open the app on it. */
    | "notLinked"
    /** Not opened although Polaris tried to switch it on and open the app. */
    | "cannotWake"
    | "lost"
    | "failed";

export interface ShowReport {
    readonly phase: "loading" | "playing" | "paused" | "buffering" | "ended" | "failed";
    readonly position?: number | null;
    readonly duration?: number | null;
    readonly volume?: number | null;
    readonly muted?: boolean | null;
    readonly page?: number | null;
    readonly pages?: number | null;
    /** How a call is laid out, which the TV's own remote changes too. */
    readonly layout?: RoomLayout;
    /** How many of a slide's animation steps have played. */
    readonly step?: number | null;
}

export interface Show {
    /** Replaced only by `renew`, before the sender has been told it. */
    id: string;
    readonly userId: string;
    readonly keyId: string;
    readonly tvName: string;
    readonly title: string;
    readonly content: ShowContent;
    readonly createdAt: number;
    readonly until: number;
    state: CastState;
    reason: ShowReason | null;
    /** When a show no TV page has taken is given up on, and what is said then. */
    openBy: number;
    missed: "notOpened" | "notLinked" | "cannotWake";
    page: number | null;
    pages: number | null;
    layout: RoomLayout;
    /** The command that last set the layout; 0 before any. */
    layoutSeq: number;
    step: number | null;
    offeredAt: number;
    offers: number;
    /** The phone pads the TV opened for this show, closed with it. */
    pads: string[];
    /** When the TV's page took it; null while it waits. */
    claimedAt: number | null;
    tvSeenAt: number;
    ownerSeenAt: number;
    endedAt: number | null;
    seq: number;
    pending: { seq: number; command: ShowCommand }[];
}

export const SHOW_MS = 12 * 60 * 60 * 1000;
/** How long a TV is given to open what it was sent. */
export const OPEN_WITHIN_MS = 45_000;
/** How long an open page may go quiet before the TV is taken to have left. */
export const TV_QUIET_MS = 20_000;
/** A shared screen ends when its sender has not been heard from for this long.
 *  Longer than a minute: a hidden tab's timers are throttled to one a minute. */
export const OWNER_QUIET_MS = 150_000;
const KEEP_ENDED_MS = 10 * 60_000;
const OFFER_AGAIN_MS = 15_000;
const MAX_OFFERS = 3;
export const MAX_SHOWS_PER_USER = 6;
const MAX_PENDING = 20;
const SWEEP_MS = 10_000;

export class ShowRegistry {
    private readonly shows = new Map<string, Show>();
    private readonly waiters = new Map<string, () => void>();
    private timer: ReturnType<typeof setInterval> | null = null;

    constructor(private readonly onEnd: (show: Show) => void = () => {}) {}

    /** Puts something up for one TV, ending whatever that TV had. Null when the person has too many. */
    create(
        input: Pick<Show, "userId" | "keyId" | "tvName" | "title" | "content">,
        now = Date.now()
    ): Show | null {
        this.sweep(now);
        for (const show of this.shows.values()) {
            if (show.keyId === input.keyId) this.finish(show, now);
        }
        const mine = [...this.shows.values()].filter(
            (show) => show.userId === input.userId && !isOver(show.state)
        );
        if (mine.length >= MAX_SHOWS_PER_USER) return null;
        const show: Show = {
            ...input,
            id: randomUUID(),
            createdAt: now,
            until: now + SHOW_MS,
            state: initialCastState(),
            reason: null,
            openBy: now + OPEN_WITHIN_MS,
            missed: "notOpened",
            page: null,
            pages: null,
            layout: "auto",
            layoutSeq: 0,
            step: null,
            offeredAt: 0,
            offers: 0,
            pads: [],
            claimedAt: null,
            tvSeenAt: now,
            ownerSeenAt: now,
            endedAt: null,
            seq: 0,
            pending: []
        };
        this.shows.set(show.id, show);
        if (!this.timer) {
            this.timer = setInterval(() => this.sweep(), SWEEP_MS);
            this.timer.unref?.();
        }
        this.waiters.get(input.keyId)?.();
        return show;
    }

    /**
     * Offers a show its TV collected and did not open under a new id: the TV
     * ignores the same one for a minute.
     */
    renew(show: Show): void {
        if (show.claimedAt !== null || isOver(show.state) || show.offers === 0) return;
        this.shows.delete(show.id);
        show.id = randomUUID();
        show.offers = 0;
        show.offeredAt = 0;
        this.shows.set(show.id, show);
        this.waiters.get(show.keyId)?.();
    }

    get(id: string, now = Date.now()): Show | null {
        this.sweep(now);
        return this.shows.get(id) ?? null;
    }

    /** The show waiting for this TV, offered at most every few seconds and only a few times. */
    offer(keyId: string, now = Date.now()): Show | null {
        this.sweep(now);
        for (const show of this.shows.values()) {
            if (show.keyId !== keyId || show.claimedAt !== null || isOver(show.state)) continue;
            if (show.offers >= MAX_OFFERS || now - show.offeredAt < OFFER_AGAIN_MS) continue;
            show.offers += 1;
            show.offeredAt = now;
            return show;
        }
        return null;
    }

    /**
     * Waits until something is put up for this TV, the time runs out or the TV
     * hangs up. One wait per TV: a second one releases the first, so a TV cannot
     * pile up open requests.
     */
    wait(keyId: string, ms: number, signal?: AbortSignal): Promise<void> {
        this.waiters.get(keyId)?.();
        if (signal?.aborted) return Promise.resolve();
        return new Promise((resolve) => {
            const done = (): void => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", done);
                if (this.waiters.get(keyId) === done) this.waiters.delete(keyId);
                resolve();
            };
            const timer = setTimeout(done, ms);
            signal?.addEventListener("abort", done, { once: true });
            this.waiters.set(keyId, done);
        });
    }

    /** The TV's page takes the show, once. */
    claim(id: string, keyId: string, now = Date.now()): Show | null {
        const show = this.live(id, keyId, now);
        if (!show || show.claimedAt !== null) return null;
        show.claimedAt = now;
        show.tvSeenAt = now;
        show.state = reduceCast(show.state, { type: "connected" });
        return show;
    }

    /** A show still running on this TV, or null. */
    live(id: string, keyId: string, now = Date.now()): Show | null {
        const show = this.get(id, now);
        return show && show.keyId === keyId && !isOver(show.state) ? show : null;
    }

    /** One check-in of the TV's page: what it is doing in, what it was asked to do out. */
    sync(
        id: string,
        keyId: string,
        input: { readonly ack: number; readonly report: ShowReport | null },
        now = Date.now()
    ): { readonly ended: boolean; readonly commands: Show["pending"] } {
        const show = this.live(id, keyId, now);
        if (!show || show.claimedAt === null) return { ended: true, commands: [] };
        show.tvSeenAt = now;
        show.pending = show.pending.filter((one) => one.seq > input.ack);
        const report = input.report;
        if (report) {
            if (report.page !== undefined) show.page = report.page;
            if (report.pages !== undefined) show.pages = report.pages;
            // A TV that has not collected the sender's layout still reports the old one.
            if (report.layout !== undefined && input.ack >= show.layoutSeq) {
                show.layout = report.layout;
            }
            if (report.step !== undefined) show.step = report.step;
            if (report.phase === "failed") {
                show.reason = "failed";
                show.state = reduceCast(show.state, { type: "failed", message: "" });
            } else if (report.phase !== "loading") {
                show.state = reduceCast(show.state, {
                    type: "status",
                    player: report.phase === "ended" ? "idle" : report.phase,
                    finished: report.phase === "ended",
                    position: report.position,
                    duration: report.duration,
                    volume: report.volume,
                    muted: report.muted
                });
            }
            if (isOver(show.state)) this.finish(show, now);
        }
        return { ended: isOver(show.state), commands: show.pending };
    }

    /** Whether a running show is still hosting this party match. */
    hostsMatch(code: string): boolean {
        return [...this.shows.values()].some(
            (show) =>
                !isOver(show.state) &&
                show.content.kind === "game" &&
                show.content.match?.code === code
        );
    }

    /** The person's shows. Asking is how a shared screen's sender says they are still there. */
    ownedBy(userId: string, now = Date.now()): Show[] {
        this.sweep(now);
        const mine = [...this.shows.values()].filter((show) => show.userId === userId);
        for (const show of mine) show.ownerSeenAt = now;
        return mine;
    }

    /** Queues a control for the TV. False when it means nothing for this show now. */
    send(show: Show, command: ShowCommand, now = Date.now()): boolean {
        if (!showCommands(show).includes(command.command)) return false;
        show.ownerSeenAt = now;
        if (command.command === "stop") {
            this.finish(show, now);
            return true;
        }
        let asked = command;
        if (command.command === "seek") {
            const to = seekTarget(show.state, command.to);
            if (to === null) return false;
            asked = { command: "seek", to };
        }
        // Refused rather than dropping one already accepted.
        if (show.pending.length >= MAX_PENDING) return false;
        show.seq += 1;
        if (asked.command === "layout") {
            show.layout = asked.layout;
            show.layoutSeq = show.seq;
        }
        show.pending = [...show.pending, { seq: show.seq, command: asked }];
        return true;
    }

    /** Ends a show on the word of the TV it was on. */
    close(id: string, keyId: string, failed: boolean, now = Date.now()): void {
        const show = this.live(id, keyId, now);
        if (!show) return;
        if (failed) show.reason = "failed";
        this.finish(show, now);
    }

    finish(show: Show, now = Date.now()): void {
        if (show.endedAt !== null) return;
        show.state = reduceCast(show.state, { type: "stopped" });
        show.endedAt = now;
        show.pending = [];
        this.onEnd(show);
    }

    sweep(now = Date.now()): void {
        for (const [id, show] of this.shows) {
            if (show.endedAt !== null) {
                if (now - show.endedAt > KEEP_ENDED_MS) this.shows.delete(id);
                continue;
            }
            let reason: ShowReason | null = null;
            if (show.claimedAt === null) {
                if (now > show.openBy) reason = show.missed;
            } else if (now - show.tvSeenAt > TV_QUIET_MS) reason = "lost";
            if (reason) {
                show.reason = reason;
                show.state = reduceCast(show.state, { type: "failed", message: "" });
                this.finish(show, now);
            } else if (
                now > show.until ||
                (show.content.kind === "screen" && now - show.ownerSeenAt > OWNER_QUIET_MS)
            ) {
                this.finish(show, now);
            }
        }
        if (this.shows.size === 0 && this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}

/** The controls that mean something for this show as it is now. */
export function showCommands(show: Show): readonly ShowCommandName[] {
    const { kind } = show.content;
    if (isOver(show.state) || kind === "screen" || kind === "game") return ["stop"];
    if (show.content.kind === "meeting") {
        // The TV's sound and the layout; the call itself is the sender's seat's.
        return show.claimedAt === null ? ["stop"] : ["mute", "layout", "stop"];
    }
    switch (show.content.media) {
        case "video":
        case "audio":
            return allowedCommands(show.state);
        case "pdf":
            return show.claimedAt === null ? ["stop"] : ["previous", "next", "stop"];
        case "slides":
            return show.claimedAt === null ? ["stop"] : ["previous", "next", "goto", "stop"];
        case "image":
            return ["stop"];
    }
}
