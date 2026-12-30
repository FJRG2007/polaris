/**
 * A game on a TV, over HTTP and with the real match store: who may send it,
 * what the TV is given, what its pads reach, and what closes when it ends.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as matches from "../../../../arcade/src/lib/party/match-store";

const { allowed } = vi.hoisted(() => ({ allowed: { value: true } }));

vi.mock("@polaris/auth", () => ({ can: async () => allowed.value }));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => ({ name: "Sample Person", locale: "en-US" }) },
        apiKey: {
            count: async () => 1,
            findMany: async () => [
                { id: TV, name: "TV", clientName: "Living room", clientBuild: 23 }
            ]
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key", POLARIS_DATA_DIR: "/tmp/polaris" })
}));
vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: "owner" }) }));
vi.mock("@/lib/session", () => ({ backgroundUser: async () => null, sessionCan: async () => false }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/cast/cast-service", () => ({
    CastRefusal: class extends Error {},
    castSessionsOf: () => [],
    startCast: vi.fn(),
    readSource: vi.fn()
}));
vi.mock("@/lib/chat/call-server", () => ({ callServer: async () => null }));
vi.mock("@/lib/tv/show/room-seat", () => ({ roomSeat: async () => null }));
vi.mock("@/lib/app-extensions/registry", async () => {
    const { arcadeExtension } = await import("../../../../arcade/src/lib/arcade-extension");
    return { tvGames: async () => arcadeExtension.tvGames };
});

const TV = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "https://polaris.example";

const sessions = await import("@/app/api/cast/sessions/route");
const openRoute = await import("@/app/api/tv/show/open/route");
const padRoute = await import("@/app/api/tv/show/pad/route");
const onePad = await import("@/app/api/tv/show/pad/[id]/route");
const service = await import("@/lib/tv/show/service");
const pads = await import("@/lib/arcade/phone-pads");

const json = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

const send = (source: unknown, deviceId = `polaris:${TV}`) =>
    sessions.POST(json("/api/cast/sessions", { deviceId, source, title: "A game" }));

/** What the TV does with what it was just sent. */
async function open(sent: Response) {
    const { session } = (await sent.json()) as { session: { id: string; deviceId: string } };
    const show = service.tvShows.get(session.id)!;
    const ticket = service.openPath(show, "en-US").split("#")[1]!;
    const response = await openRoute.POST(json("/api/tv/show/open", { ticket }));
    const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0]!;
    return { id: session.id, cookie, body: await response.json() };
}

/** A match as a send names it: its code and one host token. */
const openMatch = (ownerId = "owner") => {
    const opened = matches.openMatch({
        kind: "three",
        ownerId,
        quiz: null,
        guests: true,
        playAs: null
    })!;
    return { code: opened.code, token: opened.token };
};

beforeEach(() => {
    allowed.value = true;
    matches.resetMatches();
    for (const show of service.tvShows.ownedBy("owner")) service.tvShows.finish(show);
});

describe("sending a game to a TV", () => {
    it("is refused to somebody without Games, for a game that does not exist, or without its match", async () => {
        allowed.value = false;
        expect((await send({ kind: "game", gameId: "new-york" })).status).toBe(422);
        allowed.value = true;
        expect((await send({ kind: "game", gameId: "nothing" })).status).toBe(422);
        expect((await send({ kind: "game", gameId: "three-in-a-row" })).status).toBe(422);
        expect((await send({ kind: "game", gameId: "../x" })).status).toBe(400);
        expect((await send({ kind: "game", gameId: "new-york", extra: 1 })).status).toBe(400);
    });

    it("refuses another person's match, a wrong token and a match of another game", async () => {
        const theirs = openMatch("somebody-else");
        const mine = openMatch();
        const game = { kind: "game", gameId: "three-in-a-row" };
        expect((await send({ ...game, match: theirs })).status).toBe(422);
        expect((await send({ ...game, match: { ...mine, token: "0".repeat(32) } })).status).toBe(422);
        expect((await send({ ...game, gameId: "sea-battle", match: mine })).status).toBe(422);
    });

    it("gives the TV the match, keeps its token off the sender's view, and ends it with the show", async () => {
        const match = openMatch();
        const sent = await send({ kind: "game", gameId: "three-in-a-row", match });
        const copy = sent.clone();
        expect(await copy.text()).not.toContain(match.token);
        const tv = await open(sent);
        expect(tv.body.game).toEqual({ id: "three-in-a-row", match });
        service.controlShow("owner", tv.id, { command: "stop" });
        await vi.waitFor(() => expect(matches.holdsSeat(match.code, match.token)).toBe(false));
    });

    it("keeps the match when the same one is sent again", async () => {
        const match = openMatch();
        await send({ kind: "game", gameId: "three-in-a-row", match });
        await send({ kind: "game", gameId: "three-in-a-row", match });
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(matches.holdsSeat(match.code, match.token)).toBe(true);
    });
});

describe("the pads of a game on a TV", () => {
    it("opens one for the sender, reaches no other, and closes it with the show", async () => {
        const tv = await open(await send({ kind: "game", gameId: "new-york" }));
        const headers = { cookie: tv.cookie };
        const made = await padRoute.POST(json("/api/tv/show/pad", { game: "other" }, headers));
        const pad = (await made.json()) as { id: string };
        expect(pads.waitingPads("owner")).toMatchObject([{ id: pad.id, game: "new-york" }]);

        const other = pads.openPad("owner")!;
        const at = (id: string) => ({ params: Promise.resolve({ id }) });
        const put = (id: string) =>
            onePad.PUT(new Request(`${ORIGIN}/api/tv/show/pad/${id}`, { headers }), at(id));
        expect((await put(pad.id)).status).toBe(200);
        expect((await put(other.id)).status).toBe(404);

        service.controlShow("owner", tv.id, { command: "stop" });
        expect(pads.waitingPads("owner").map((one) => one.id)).toEqual([other.id]);
        expect((await put(pad.id)).status).toBe(401);
    });

    it("refuses a request with no show, a party game's show, and a sender who lost Games", async () => {
        const post = (cookie: string) =>
            padRoute.POST(json("/api/tv/show/pad", {}, { cookie }));
        expect((await post("")).status).toBe(401);
        const party = await open(
            await send({ kind: "game", gameId: "three-in-a-row", match: openMatch() })
        );
        expect((await post(party.cookie)).status).toBe(401);
        const solo = await open(await send({ kind: "game", gameId: "new-york" }));
        allowed.value = false;
        expect((await post(solo.cookie)).status).toBe(401);
    });
});
