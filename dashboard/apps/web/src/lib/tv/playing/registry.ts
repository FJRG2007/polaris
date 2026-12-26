/**
 * What each connected TV last said is playing, and the commands waiting for it.
 *
 * Held in memory: it is true for seconds, and a TV says it again when the Polaris
 * it reports to no longer knows. One entry per TV key, dropped once the TV stops
 * checking in.
 */

import type { TvPlaybackCommand, TvSession } from "./schema";

/** A TV with something playing asks at least every 25 seconds. */
export const PLAYING_STALE_MS = 60_000;
/** A command the TV did not collect by then is not carried out later. */
export const COMMAND_TTL_MS = 10_000;
const COMMANDS_MAX = 8;
/** Requests one TV may hold open here at once. */
const WAITERS_MAX = 2;

export interface TvPlaying {
    readonly app: string;
    readonly appName: string;
    readonly title: string;
    readonly subtitle: string;
    readonly state: TvSession["state"];
    /** Where it is now, worked out from what was reported. */
    readonly positionMs: number | null;
    readonly durationMs: number | null;
    readonly speed: number;
    readonly actions: TvSession["actions"];
    readonly artworkId: string | null;
}

interface Entry {
    session: Omit<TvSession, "artwork"> | null;
    reportedAt: number;
    seenAt: number;
    artwork: { id: string; data: string } | null;
    commands: { command: TvPlaybackCommand; at: number }[];
    waiters: Set<() => void>;
}

export class PlayingRegistry {
    private readonly entries = new Map<string, Entry>();

    constructor(private readonly now: () => number = Date.now) {}

    /** Takes a TV's report. `wantArtwork` asks it to send the picture it named. */
    report(tv: string, session: TvSession | null): { wantArtwork: boolean } {
        this.prune();
        const entry = this.entry(tv);
        const at = this.now();
        entry.seenAt = at;
        entry.reportedAt = at;
        if (!session) {
            entry.session = null;
            entry.artwork = null;
            entry.commands = [];
            return { wantArtwork: false };
        }
        const { artwork, ...rest } = session;
        entry.session = rest;
        if (artwork && rest.artworkId) entry.artwork = { id: rest.artworkId, data: artwork };
        else if (entry.artwork?.id !== rest.artworkId) entry.artwork = null;
        return { wantArtwork: rest.artworkId !== null && entry.artwork === null };
    }

    read(tv: string): TvPlaying | null {
        const entry = this.entries.get(tv);
        const session = entry?.session;
        const now = this.now();
        if (!entry || !session || now - entry.seenAt > PLAYING_STALE_MS) return null;
        let positionMs = session.positionMs;
        if (positionMs !== null && session.state === "playing") {
            positionMs += Math.round((session.ageMs + now - entry.reportedAt) * session.speed);
            positionMs = Math.max(0, Math.min(positionMs, session.durationMs ?? positionMs));
        }
        const { app, appName, title, subtitle, state, durationMs, speed, actions, artworkId } =
            session;
        return {
            app,
            appName,
            title,
            subtitle,
            state,
            positionMs,
            durationMs,
            speed,
            actions,
            artworkId: entry.artwork ? artworkId : null
        };
    }

    artwork(tv: string, id: string): string | null {
        const held = this.entries.get(tv)?.artwork;
        return held?.id === id ? held.data : null;
    }

    /** Queues a command for what is playing; false when that is no longer playing. */
    send(tv: string, command: TvPlaybackCommand): boolean {
        const entry = this.entries.get(tv);
        if (!entry || this.read(tv)?.app !== command.app) return false;
        entry.commands.push({ command, at: this.now() });
        if (entry.commands.length > COMMANDS_MAX) entry.commands.shift();
        for (const wake of [...entry.waiters]) wake();
        return true;
    }

    /** The commands waiting for a TV, waiting up to `ms` for the first one. */
    async collect(tv: string, ms: number, signal?: AbortSignal): Promise<TvPlaybackCommand[]> {
        const entry = this.entry(tv);
        entry.seenAt = this.now();
        if (entry.commands.length === 0 && ms > 0 && !signal?.aborted) {
            await new Promise<void>((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    signal?.removeEventListener("abort", done);
                    entry.waiters.delete(done);
                    resolve();
                };
                const timer = setTimeout(done, ms);
                signal?.addEventListener("abort", done);
                entry.waiters.add(done);
                if (entry.waiters.size > WAITERS_MAX) entry.waiters.values().next().value?.();
            });
        }
        // A TV that hung up takes nothing: the command waits for its next ask.
        if (signal?.aborted) return [];
        const now = this.now();
        entry.seenAt = now;
        return entry.commands
            .splice(0)
            .filter(({ at }) => now - at <= COMMAND_TTL_MS)
            .map(({ command }) => command);
    }

    private entry(tv: string): Entry {
        let entry = this.entries.get(tv);
        if (!entry) {
            entry = {
                session: null,
                reportedAt: this.now(),
                seenAt: this.now(),
                artwork: null,
                commands: [],
                waiters: new Set()
            };
            this.entries.set(tv, entry);
        }
        return entry;
    }

    private prune(): void {
        const before = this.now() - PLAYING_STALE_MS;
        for (const [tv, entry] of this.entries) {
            if (entry.seenAt < before && entry.waiters.size === 0) this.entries.delete(tv);
        }
    }
}
