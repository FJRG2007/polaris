/**
 * The music in a year in review, asked of the provider somebody connected.
 *
 * Polaris keeps no listening history, so both answers are the provider's own
 * "last twelve months", not the calendar year:
 * https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks
 * https://www.last.fm/api/show/user.getTopTracks
 * Spotify sends `preview_url` only to applications that had it before
 * November 2024, so a soundtrack plays when there is one and is not missed.
 */

import { z } from "zod";
import { pickImage } from "./art";
import * as core from "@polaris/core";
import { prisma } from "@polaris/db";
import { lastfmApiKey } from "@/lib/presence-activity/lastfm-poll";
import { listConnections, readCredential, updateCredential } from "@/lib/connections/store";
import {
    SPOTIFY_PROVIDER,
    SPOTIFY_TOP_SCOPE,
    findSpotifyCover,
    spotifyAccessToken,
    spotifyClientFor
} from "@/lib/connections/spotify";

const LASTFM_PROVIDER = "lastfm";
const TIMEOUT_MS = 8_000;
const LIMIT = 5;

export interface MusicAnswer {
    readonly music: core.RecapMusic | null;
    /** A Spotify link made before Polaris asked to read top tracks. */
    readonly reconnect: boolean;
    /** `unasked`: no provider to ask. `failed`: one did not answer. `empty`: it had nothing. */
    readonly outcome: "found" | "empty" | "failed" | "unasked";
}

const offered = z.object({ url: z.string(), width: z.number().nullish() });
/** Last.fm's own shape for the same thing: a list of sizes, the address under `#text`. */
const lastfmImages = z.array(z.object({ "#text": z.string() })).optional();
const fromLastfmImages = (images: z.infer<typeof lastfmImages>): string | null =>
    pickImage((images ?? []).map((image) => ({ url: image["#text"] })));

const httpsUrl = (value: unknown): string | null =>
    typeof value === "string" && value.startsWith("https://") ? value : null;

const spotifyTracks = z.object({
    items: z.array(
        z.object({
            name: z.string(),
            preview_url: z.string().nullish(),
            artists: z.array(z.object({ name: z.string() })),
            album: z.object({ images: z.array(offered).optional() }).optional()
        })
    )
});
const spotifyArtists = z.object({
    items: z.array(z.object({ name: z.string(), images: z.array(offered).optional() }))
});
const lastfmTracks = z.object({
    toptracks: z.object({
        track: z.array(
            z.object({
                name: z.string(),
                artist: z.object({ name: z.string() }),
                image: lastfmImages
            })
        )
    })
});
const lastfmArtists = z.object({
    topartists: z.object({
        artist: z.array(z.object({ name: z.string(), image: lastfmImages }))
    })
});

async function json<T>(
    url: string,
    schema: z.ZodType<T>,
    headers?: Record<string, string>
): Promise<T> {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`the music provider answered ${response.status}`);
    return schema.parse(await response.json());
}

async function fromSpotify(userId: string, connectionId: string): Promise<core.RecapMusic | null> {
    const credential = await readCredential(connectionId);
    if (!credential) return null;
    const client = await spotifyClientFor(userId, credential);
    if (!client) return null;
    const token = await spotifyAccessToken(client, credential);
    if (!token) return null;
    if (token.refreshed) await updateCredential(connectionId, token.refreshed);
    const headers = { authorization: `Bearer ${token.accessToken}` };
    const query = `time_range=long_term&limit=${LIMIT}`;
    const [tracks, artists] = await Promise.all([
        json(`https://api.spotify.com/v1/me/top/tracks?${query}`, spotifyTracks, headers),
        json(`https://api.spotify.com/v1/me/top/artists?${query}`, spotifyArtists, headers)
    ]);
    return {
        source: "spotify",
        tracks: tracks.items.map((track) => ({
            name: track.name,
            artists: track.artists.map((artist) => artist.name).join(", "),
            imageUrl: pickImage(track.album?.images),
            previewUrl: httpsUrl(track.preview_url)
        })),
        artists: artists.items.map((artist) => artist.name),
        artistImages: artists.items.map((artist) => pickImage(artist.images))
    };
}

async function fromLastfm(username: string): Promise<core.RecapMusic | null> {
    const apiKey = await lastfmApiKey();
    if (!apiKey) return null;
    const address = (method: string): string =>
        `https://ws.audioscrobbler.com/2.0/?${new URLSearchParams({
            method,
            user: username,
            api_key: apiKey,
            format: "json",
            period: "12month",
            limit: String(LIMIT)
        }).toString()}`;
    const [tracks, artists] = await Promise.all([
        json(address("user.gettoptracks"), lastfmTracks),
        json(address("user.gettopartists"), lastfmArtists)
    ]);
    return {
        source: "lastfm",
        // Last.fm mostly has no covers any more; Spotify's search finds them when the
        // deployment has an app connected, and answers null when it does not.
        tracks: await Promise.all(
            tracks.toptracks.track.map(async (track) => ({
                name: track.name,
                artists: track.artist.name,
                imageUrl:
                    fromLastfmImages(track.image) ??
                    (await findSpotifyCover(track.name, track.artist.name)),
                previewUrl: null
            }))
        ),
        artists: artists.topartists.artist.map((artist) => artist.name),
        artistImages: artists.topartists.artist.map((artist) => fromLastfmImages(artist.image))
    };
}

/** Spotify first, then Last.fm. A provider that fails is no music, never no recap. */
export async function recapMusic(userId: string): Promise<MusicAnswer> {
    const settings = await prisma.userActivitySettings.findUnique({
        where: { userId },
        select: { spotify: true }
    });
    if (settings && !settings.spotify) return { music: null, reconnect: false, outcome: "unasked" };
    const [spotify, lastfm] = await Promise.all([
        listConnections(userId, SPOTIFY_PROVIDER),
        listConnections(userId, LASTFM_PROVIDER)
    ]);
    const linked = spotify.find((one) => one.scope.split(/[\s,]+/).includes(SPOTIFY_TOP_SCOPE));
    const attempts: (() => Promise<core.RecapMusic | null>)[] = [];
    if (linked) attempts.push(() => fromSpotify(userId, linked.id));
    if (lastfm[0]) attempts.push(() => fromLastfm(lastfm[0]!.label));
    let outcome: MusicAnswer["outcome"] = attempts.length > 0 ? "empty" : "unasked";
    for (const attempt of attempts) {
        try {
            const music = await attempt();
            if (music && music.tracks.length > 0)
                return { music, reconnect: false, outcome: "found" };
            if (!music) outcome = "failed";
        } catch (caught) {
            outcome = "failed";
            console.warn(
                "polaris: the year's music was not read:",
                caught instanceof Error ? caught.message : caught
            );
        }
    }
    return { music: null, reconnect: spotify.length > 0 && !linked, outcome };
}
