/**
 * The cover of a song known only by its title and artist: found once, kept,
 * and left alone for as long as Spotify asked when it says to slow down.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    client: { clientId: "id", clientSecret: "secret" } as { clientId: string; clientSecret: string } | null
}));

vi.mock("@/lib/connections/oauth-app", () => ({
    oauthClientFor: async () => state.client
}));

const spotify = await import("@/lib/connections/spotify");

const NOW = 1_800_000_000_000;

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers });
}

const TOKEN = { access_token: "app-token", expires_in: 3600 };
const FOUND = {
    tracks: {
        items: [
            {
                album: {
                    images: [
                        { url: "https://i.scdn.co/image/large", width: 640, height: 640 },
                        { url: "https://i.scdn.co/image/small", width: 64, height: 64 }
                    ]
                }
            }
        ]
    }
};

let calls: string[];
let answers: Response[];

beforeEach(() => {
    spotify.resetSpotifyCovers();
    state.client = { clientId: "id", clientSecret: "secret" };
    calls = [];
    answers = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
        calls.push(String(input));
        return answers.shift() ?? reply(500, {});
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("finding a cover", () => {
    it("returns an i.scdn.co image and asks once per song", async () => {
        answers.push(reply(200, TOKEN), reply(200, FOUND));
        const url = await spotify.findSpotifyCover("Song", "Artist", NOW);
        expect(url).toBe("https://i.scdn.co/image/large");
        expect(new URL(url as string).hostname).toBe("i.scdn.co");
        const before = calls.length;
        expect(await spotify.findSpotifyCover("SONG", "artist", NOW + 1_000)).toBe(url);
        expect(calls).toHaveLength(before);
    });

    it("remembers a song Spotify does not know, for a short while", async () => {
        answers.push(reply(200, TOKEN), reply(200, { tracks: { items: [] } }));
        expect(await spotify.findSpotifyCover("Nope", "Nobody", NOW)).toBeNull();
        const before = calls.length;
        expect(await spotify.findSpotifyCover("Nope", "Nobody", NOW + 1_000)).toBeNull();
        expect(calls).toHaveLength(before);
    });

    it("stops every lookup for as long as a 429 says", async () => {
        answers.push(reply(200, TOKEN), reply(429, {}, { "retry-after": "20" }));
        expect(await spotify.findSpotifyCover("A", "B", NOW)).toBeNull();
        const before = calls.length;
        expect(await spotify.findSpotifyCover("C", "D", NOW + 10_000)).toBeNull();
        expect(calls).toHaveLength(before);
        answers.push(reply(200, FOUND));
        expect(await spotify.findSpotifyCover("C", "D", NOW + 21_000)).toBe(
            "https://i.scdn.co/image/large"
        );
    });

    it("is null, with no request, when no Spotify application is connected", async () => {
        state.client = null;
        expect(await spotify.findSpotifyCover("A", "B", NOW)).toBeNull();
        expect(calls).toHaveLength(0);
    });

    it("is null when Spotify is unreachable", async () => {
        vi.stubGlobal("fetch", async () => {
            throw new Error("offline");
        });
        expect(await spotify.findSpotifyCover("A", "B", NOW)).toBeNull();
    });
});
