/** A level is opened by the server only once earned, and its stars are saved. */

import { fakeDb } from "./fake-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as any }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_, key: string) => state.db[key] })
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: async () => ({ id: "ana", name: "Ana" }),
            requirePermission: async () => ({ id: "ana", name: "Ana" }),
            sessionCan: async () => false
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) },
        i18nLocaleService: { getUserLocale: async () => "en-US" },
        notificationsDispatch: { notify: async () => undefined }
    }
}));

import * as store from "../../../../arcade/src/lib/party/match-store";
import { levelStarsOf } from "../../../../arcade/src/lib/progress/level-stars";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
import * as progressRoute from "../../../../arcade/src/routes/api/arcade/progress/route";
import { POST as act } from "../../../../arcade/src/routes/api/arcade/party/[code]/act/route";

const send = (body: unknown) =>
    new Request("http://polaris.test/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
const level = (number: unknown) =>
    open(send({ kind: "memory", play: true, guests: false, level: number }));

beforeEach(() => {
    state.db = fakeDb();
});
afterEach(() => {
    store.resetMatches();
    vi.useRealTimers();
});

describe("the level path on the server", () => {
    it("refuses a level not yet earned, and one that does not exist", async () => {
        expect(await (await level(2)).json()).toEqual({ error: "locked" });
        for (const none of [0, 31, 1.5, "1"]) expect((await level(none)).status).toBe(400);
        const other = { kind: "mines", play: true, guests: false, level: 1 };
        expect((await open(send(other))).status).toBe(400);
    });

    it("saves the stars of a cleared level and opens the next", async () => {
        const { code, token } = await (await level(1)).json();
        vi.useFakeTimers({ toFake: ["Date"] });
        const flip = async (card: number) => {
            // A seat may send only so many actions a second
            vi.advanceTimersByTime(200);
            const response = await act(send({ token, action: { type: "flip", card } }), {
                params: Promise.resolve({ code })
            });
            expect(response.status).toBe(200);
        };
        // The deal is the server's: it is learned as a player does, card by card
        // A new stream is told the table as it stands at once
        const read = () => {
            let seen!: { cards: readonly (number | null)[]; taken: readonly (number | null)[] };
            store.watchMatch(
                code,
                token,
                (event) => {
                    if (event.type === "view") seen = event.view.memory!;
                },
                () => undefined
            )?.();
            return seen;
        };
        expect(read().cards).toHaveLength(6);
        const faces: number[] = [];
        for (let card = 0; card < 6; card++) {
            await flip(card);
            faces[card] = read().cards[card]!;
        }
        for (const face of new Set(faces))
            for (const [card, each] of faces.entries())
                if (each === face && read().taken[card] === null) await flip(card);

        await vi.waitFor(async () => expect(await levelStarsOf("ana")).toEqual({ 1: 3 }), {
            timeout: 4000
        });
        const answered = await progressRoute.GET(
            new Request("http://polaris.test/api?levels=memory")
        );
        expect(await answered.json()).toEqual({ stars: { 1: 3 } });
        // Stars are not the game's best score
        expect(state.db.arcadeGameProgress.rows[0].bestScore).toBeNull();
        expect((await level(2)).status).toBe(200);
        expect((await level(3)).status).toBe(409);
    });
});
