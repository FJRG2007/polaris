/**
 * Reading what the Spotify app on this computer is playing, with no linked
 * account.
 *
 * What is pinned: the Windows media session line is read with its position held
 * inside the song's length, paused is nothing playing, the window title is the
 * fallback and Spotify's own name in it is no song, no `r` line is Spotify not
 * running; the macOS answer is read only while playing; and the watcher says a
 * song once when it starts, again on a new song, a seek or the heartbeat, once
 * when it stops - and nothing at all when it could not look.
 */

import { describe, expect, it, vi } from "vitest";
import {
    MusicWatcher,
    MUSIC_REPEAT_MS,
    parseOsascript,
    parseSpotifyLook,
    parseSpotifyTitle,
    SPOTIFY_APPLESCRIPT,
    spotifyReader,
    type SpotifyLook
} from "@/main/media-detect";
import { SPOTIFY_COMMAND } from "@/main/game-detect";

describe("reading the Spotify window title", () => {
    it("reads Artist - Song, splitting on the first dash only", () => {
        expect(parseSpotifyTitle("Daft Punk - One More Time - Radio Edit")).toEqual({
            title: "One More Time - Radio Edit",
            artist: "Daft Punk",
            app: "spotify"
        });
    });

    it("reads Spotify's own name, and a title with no dash, as no song", () => {
        expect(parseSpotifyTitle("Spotify")).toBeNull();
        expect(parseSpotifyTitle("Spotify Premium")).toBeNull();
        expect(parseSpotifyTitle("spotify free")).toBeNull();
        expect(parseSpotifyTitle("Home")).toBeNull();
        expect(parseSpotifyTitle(" - Song")).toBeNull();
        expect(parseSpotifyTitle("")).toBeNull();
    });
});

describe("reading the Windows media session", () => {
    it("reads a playing session, holding the position inside the length", () => {
        const text = "r\r\ng\tPlaying\tSong  Name\tArtist\tAlbum\t250000\t200000\r\n";
        expect(parseSpotifyLook(text)).toEqual({
            running: true,
            track: { title: "Song Name", artist: "Artist", album: "Album", positionMs: 200000, durationMs: 200000, app: "spotify" }
        });
    });

    it("drops a length or position that is not a number, and an empty album", () => {
        expect(parseSpotifyLook("r\ng\tPlaying\tSong\tArtist\t\t-5\t0\n")).toEqual({
            running: true,
            track: { title: "Song", artist: "Artist", app: "spotify" }
        });
    });

    it("reads paused as running with nothing playing, without looking at window titles", () => {
        expect(parseSpotifyLook("r\ng\tPaused\tSong\tArtist\tAlbum\t1000\t2000\nt\tArtist - Song\n")).toEqual({ running: true, track: null });
    });

    it("falls back to the window title when there is no session", () => {
        expect(parseSpotifyLook("r\nt\tSpotify Premium\nt\tArtist - Song\n")).toEqual({
            running: true,
            track: { title: "Song", artist: "Artist", app: "spotify" }
        });
        expect(parseSpotifyLook("r\nt\tSpotify\n")).toEqual({ running: true, track: null });
    });

    it("reads no r line as Spotify not running", () => {
        expect(parseSpotifyLook("")).toEqual({ running: false, track: null });
        expect(parseSpotifyLook("t\tArtist - Song\n")).toEqual({ running: false, track: null });
    });

    it("asks the shell in one line and only while Spotify runs", () => {
        expect(SPOTIFY_COMMAND.trimEnd()).not.toMatch(/[\r\n]/);
        expect(SPOTIFY_COMMAND).toContain("Get-Process -Name Spotify");
        expect(SPOTIFY_COMMAND).toContain("SourceAppUserModelId -like '*Spotify*'");
    });
});

describe("reading Spotify on macOS", () => {
    it("never starts Spotify to ask it", () => {
        expect(SPOTIFY_APPLESCRIPT.startsWith('if application "Spotify" is running then')).toBe(true);
    });

    it("reads a playing answer, and anything else as nothing playing", () => {
        expect(parseOsascript("playing\tSong\tArtist\tAlbum\t61000\t180000\n")).toEqual({
            title: "Song",
            artist: "Artist",
            album: "Album",
            positionMs: 61000,
            durationMs: 180000,
            app: "spotify"
        });
        expect(parseOsascript("paused\tSong\tArtist\tAlbum\t61000\t180000\n")).toBeNull();
        expect(parseOsascript("stopped\n")).toBeNull();
        expect(parseOsascript("")).toBeNull();
    });

    it("reads nothing at all on Linux", async () => {
        expect(await spotifyReader("linux")()).toEqual({ running: false, track: null });
    });
});

const SONG = { title: "Song", artist: "Artist", album: "Album", durationMs: 200_000, app: "spotify" as const };

function playing(positionMs: number, title = "Song"): SpotifyLook {
    return { running: true, track: { ...SONG, title, positionMs } };
}

describe("watching Spotify", () => {
    function watcher(looks: (SpotifyLook | Error)[]) {
        const said = vi.fn();
        const music = new MusicWatcher(said, async () => {
            const next = looks.shift();
            if (!next || next instanceof Error) throw next ?? new Error("no look");
            return next;
        });
        return { music, said };
    }

    it("says the song on the first look and again only when it changes", async () => {
        const { music, said } = watcher([playing(0), playing(5_000), playing(10_000, "Other")]);
        expect(await music.check(0)).toBe(true);
        expect(said).toHaveBeenLastCalledWith(playing(0).track);
        await music.check(5_000);
        expect(said).toHaveBeenCalledTimes(1);
        expect(music.playing()?.positionMs).toBe(5_000);
        await music.check(10_000);
        expect(said).toHaveBeenCalledTimes(2);
        expect(said).toHaveBeenLastCalledWith(playing(10_000, "Other").track);
    });

    it("says nothing playing once, on the first look too", async () => {
        const { music, said } = watcher([{ running: false, track: null }, { running: false, track: null }]);
        expect(await music.check(0)).toBe(false);
        await music.check(15_000);
        expect(said).toHaveBeenCalledTimes(1);
        expect(said).toHaveBeenCalledWith(null);
    });

    it("says the same song again as the heartbeat", async () => {
        const { music, said } = watcher([playing(0), playing(30_000), playing(MUSIC_REPEAT_MS)]);
        await music.check(0);
        await music.check(30_000);
        expect(said).toHaveBeenCalledTimes(1);
        await music.check(MUSIC_REPEAT_MS);
        expect(said).toHaveBeenCalledTimes(2);
    });

    it("says it again when somebody skips within the song", async () => {
        const { music, said } = watcher([playing(0), playing(5_000), playing(90_000)]);
        await music.check(0);
        await music.check(5_000);
        await music.check(10_000);
        expect(said).toHaveBeenCalledTimes(2);
        expect(said).toHaveBeenLastCalledWith(playing(90_000).track);
    });

    it("says nothing playing once when it is paused", async () => {
        const { music, said } = watcher([playing(0), { running: true, track: null }, { running: true, track: null }]);
        await music.check(0);
        expect(await music.check(5_000)).toBe(true);
        await music.check(10_000);
        expect(said).toHaveBeenCalledTimes(2);
        expect(said).toHaveBeenLastCalledWith(null);
        expect(music.playing()).toBeNull();
    });

    it("says nothing when it could not look, and keeps what it had", async () => {
        const { music, said } = watcher([playing(0), new Error("shell gone")]);
        await music.check(0);
        expect(await music.check(5_000)).toBe(true);
        expect(said).toHaveBeenCalledTimes(1);
        expect(music.playing()).toEqual(playing(0).track);
    });
});
