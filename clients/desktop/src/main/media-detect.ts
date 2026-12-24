/**
 * What the Spotify app on this computer is playing, the way Discord shows it
 * without a linked account: read from the computer itself rather than from
 * Spotify's servers.
 *
 * - Windows: the media session Spotify publishes to the system (the one the
 *   volume flyout shows), asked through the PowerShell the game watcher keeps
 *   open (`SPOTIFY_COMMAND`), and the window title ("Artist - Song") where no
 *   session can be read.
 * - macOS: Spotify's own AppleScript dictionary, asked only while it is
 *   running (`pgrep` first), so a look never starts the app.
 * - Linux: not read. The player says what it plays over D-Bus (MPRIS), and
 *   there is nothing here to speak it with.
 *
 * Only the song leaves this module. Paused or stopped is nothing playing.
 *
 * The parsers are pure and tested; the reading is not, because it needs the
 * operating system it is reading.
 */

import type { MusicActivity } from "../shared/bridge";
import { run, sharedWindowsLister } from "./game-detect";

/** How often to look while Spotify is running. */
export const PLAYING_CHECK_MS = 5_000;

/** How often to look for Spotify starting, while it is not running. */
export const IDLE_CHECK_MS = 15_000;

/** How often the same song is said again, to keep it from lapsing on the server. */
export const MUSIC_REPEAT_MS = 60_000;

/** How far the position may stray from the clock before it counts as a seek. */
export const SEEK_DRIFT_MS = 10_000;

/** One look at the Spotify app. */
export interface SpotifyLook {
    readonly running: boolean;
    readonly track: MusicActivity | null;
}

const NOTHING: SpotifyLook = { running: false, track: null };

/** A whole number of milliseconds a field holds, or nothing. */
function millis(text: string | undefined, positive: boolean): number | undefined {
    if (!text || !/^\d{1,9}$/.test(text.trim())) return undefined;
    const value = Number(text.trim());
    return positive && value <= 0 ? undefined : value;
}

function clean(text: string | undefined): string {
    return (text ?? "").replace(/\s+/g, " ").trim();
}

/** A song as it is read, without the fields the reading did not have. */
function track(title: string, artist: string, album: string, positionMs?: number, durationMs?: number): MusicActivity | null {
    if (!title || !artist) return null;
    return {
        title,
        artist,
        ...(album ? { album } : {}),
        ...(positionMs !== undefined ? { positionMs } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        app: "spotify"
    };
}

/**
 * The Spotify window's title read as a song. Spotify titles its window
 * "Artist - Song" while it plays and its own name ("Spotify", "Spotify
 * Premium", "Spotify Free") while paused or idle.
 */
export function parseSpotifyTitle(title: string): MusicActivity | null {
    const text = clean(title);
    if (!text || /^spotify(?: premium| free)?$/i.test(text)) return null;
    const cut = text.indexOf(" - ");
    if (cut <= 0) return null;
    return track(text.slice(cut + 3).trim(), text.slice(0, cut).trim(), "");
}

/** What `SPOTIFY_COMMAND` wrote, read: `r`, then a `g` session line or `t` window titles. */
export function parseSpotifyLook(text: string): SpotifyLook {
    const lines = text.split(/\r?\n/);
    if (!lines.some((line) => line.trim() === "r")) return NOTHING;
    const session = lines.find((line) => line.startsWith("g\t"));
    if (session) {
        const [, status, title, artist, album, position, duration] = session.split("\t");
        if (status !== "Playing") return { running: true, track: null };
        const durationMs = millis(duration, true);
        let positionMs = millis(position, false);
        if (positionMs !== undefined && durationMs !== undefined) positionMs = Math.min(positionMs, durationMs);
        return { running: true, track: track(clean(title), clean(artist), clean(album), positionMs, durationMs) };
    }
    for (const line of lines) {
        if (!line.startsWith("t\t")) continue;
        const found = parseSpotifyTitle(line.slice(2));
        if (found) return { running: true, track: found };
    }
    return { running: true, track: null };
}

/**
 * Spotify's state on macOS, asked by name and only when it is running: the
 * `if ... is running` keeps the `tell` from starting it. Durations are in
 * milliseconds, the position in seconds.
 */
export const SPOTIFY_APPLESCRIPT = [
    'if application "Spotify" is running then',
    '  tell application "Spotify"',
    "    if player state is stopped then return \"stopped\"",
    "    set t to current track",
    "    return (player state as text) & tab & (name of t) & tab & (artist of t) & tab & (album of t) & tab & ((player position * 1000) as integer) & tab & (duration of t)",
    "  end tell",
    "end if",
    'return ""'
].join("\n");

/** What `SPOTIFY_APPLESCRIPT` answered: state, title, artist, album, position, length. */
export function parseOsascript(text: string): MusicActivity | null {
    const [state, title, artist, album, position, duration] = text.replace(/\r?\n$/, "").split("\t");
    if (clean(state) !== "playing") return null;
    const durationMs = millis(duration, true);
    let positionMs = millis(position, false);
    if (positionMs !== undefined && durationMs !== undefined) positionMs = Math.min(positionMs, durationMs);
    return track(clean(title), clean(artist), clean(album), positionMs, durationMs);
}

async function readMac(): Promise<SpotifyLook> {
    try {
        await run("pgrep", ["-x", "Spotify"]);
    } catch {
        // pgrep exits 1 when nothing matches.
        return NOTHING;
    }
    const answer = await run("osascript", ["-e", SPOTIFY_APPLESCRIPT]);
    return { running: true, track: parseOsascript(answer) };
}

/** How this computer is looked at, or nothing where it cannot be. */
export function spotifyReader(platform: NodeJS.Platform = process.platform): () => Promise<SpotifyLook> {
    if (platform === "win32") return async () => parseSpotifyLook(await sharedWindowsLister().spotify());
    if (platform === "darwin") return readMac;
    return async () => NOTHING;
}

function sameSong(a: MusicActivity, b: MusicActivity): boolean {
    return a.title === b.title && a.artist === b.artist && a.album === b.album && a.durationMs === b.durationMs;
}

/**
 * Looks at the Spotify app every few seconds while it runs and less often
 * while it does not, and says the song when it changes, when it is paused or
 * resumed, when somebody skips within it, and again every `MUSIC_REPEAT_MS`
 * so the server keeps believing it. A look that failed changes nothing.
 */
export class MusicWatcher {
    private current: MusicActivity | null = null;
    /** When `current` was read. */
    private seenAt = 0;
    /** When the song was last said. */
    private saidAt = 0;
    private first = true;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;

    constructor(
        private readonly onChange: (track: MusicActivity | null) => void,
        private readonly read: () => Promise<SpotifyLook> = spotifyReader()
    ) {}

    /** What is playing now, as last seen. */
    playing(): MusicActivity | null {
        return this.current;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        void this.tick();
    }

    stop(): void {
        this.running = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    private async tick(): Promise<void> {
        const spotify = await this.check();
        if (!this.running) return;
        this.timer = setTimeout(() => void this.tick(), spotify ? PLAYING_CHECK_MS : IDLE_CHECK_MS);
    }

    /** One look; answers whether Spotify was running. Public for the tests; the timer is what calls it. */
    async check(now: number = Date.now()): Promise<boolean> {
        let look: SpotifyLook;
        try {
            look = await this.read();
        } catch {
            return this.current !== null;
        }
        const next = look.track;
        const before = this.current;
        if (this.first || !before !== !next || (before && next && !sameSong(before, next))) {
            this.say(next, now);
        } else if (before && next) {
            if (this.sought(before, next, now) || now - this.saidAt >= MUSIC_REPEAT_MS) this.say(next, now);
            else {
                this.current = next;
                this.seenAt = now;
            }
        }
        return look.running;
    }

    /** Whether the position moved away from where the clock says it should be. */
    private sought(before: MusicActivity, next: MusicActivity, now: number): boolean {
        if (before.positionMs === undefined || next.positionMs === undefined) return false;
        const expected = before.positionMs + (now - this.seenAt);
        return Math.abs(next.positionMs - expected) > SEEK_DRIFT_MS;
    }

    private say(track: MusicActivity | null, now: number): void {
        this.first = false;
        this.current = track;
        this.seenAt = now;
        this.saidAt = now;
        this.onChange(track);
    }
}
