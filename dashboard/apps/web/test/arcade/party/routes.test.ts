import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    together: true,
    limited: false,
    permitted: true,
    image: null as string | null
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: async () => {
                if (!state.user) throw new Error("redirect");
                return state.user;
            },
            requirePermission: async () => {
                if (!state.user || !state.permitted) throw new Error("redirect");
                return state.user;
            },
            sessionCan: async () => state.together
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: !state.limited, retryAfterMs: 0 }) }
    }
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        arcadeQuiz: {
            findFirst: async ({ where }: { where: { ownerId: string } }) =>
                where.ownerId === "owner"
                    ? {
                          title: "T",
                          questions: [
                              {
                                  text: "Q?",
                                  options: ["a", "b"],
                                  correct: [1],
                                  seconds: 20,
                                  image: state.image
                              }
                          ]
                      }
                    : null
        }
    }
}));

import * as store from "../../../../arcade/src/lib/party/match-store";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
import { GET as held } from "../../../../arcade/src/routes/api/arcade/party/[code]/route";
import { GET as image } from "../../../../arcade/src/routes/api/arcade/party/[code]/image/[index]/route";
import { POST as act } from "../../../../arcade/src/routes/api/arcade/party/[code]/act/route";
import { POST as join } from "../../../../arcade/src/routes/api/arcade/party/[code]/join/route";
import { GET as stream } from "../../../../arcade/src/routes/api/arcade/party/[code]/stream/route";

const QUIZ = "0190a000-0000-7000-8000-000000000001";

function post(body: unknown, type = "application/json") {
    return new Request("http://localhost/api", {
        method: "POST",
        headers: { "Content-Type": type },
        body: JSON.stringify(body)
    });
}

const at = (code: string) => ({ params: Promise.resolve({ code }) });

async function opened(guests = true) {
    state.user = { id: "owner", name: "Olga" };
    const response = await open(post({ kind: "quiz", quizId: QUIZ, play: false, guests }));
    const match = (await response.json()) as { code: string; token: string };
    state.user = null;
    return match;
}

async function seated(code: string, name: string) {
    const response = await join(post({ name }), at(code));
    return ((await response.json()) as { token: string }).token;
}

describe("party routes", () => {
    beforeEach(() => {
        store.resetMatches();
        state.user = null;
        state.together = true;
        state.limited = false;
        state.permitted = true;
        state.image = null;
    });
    afterEach(() => void vi.useRealTimers());

    it("opens a match only for somebody signed in who may play with others", async () => {
        const body = { kind: "three", play: false, guests: false };
        expect((await open(post(body))).status).toBe(401);
        state.user = { id: "owner", name: "Olga" };
        state.together = false;
        expect((await open(post(body))).status).toBe(403);
    });

    it("does not run somebody else's quiz", async () => {
        state.user = { id: "other", name: "Eve" };
        const response = await open(
            post({ kind: "quiz", quizId: QUIZ, play: false, guests: true })
        );
        expect(response.status).toBe(404);
    });

    it("seats a guest by code, once per nickname", async () => {
        const { code } = await opened();
        expect((await join(post({ name: "Ana" }), at(code.toLowerCase()))).status).toBe(200);
        expect((await join(post({ name: " ANA " }), at(code))).status).toBe(409);
        expect((await join(post({ name: "" }), at(code))).status).toBe(400);
        expect((await join(post({ name: "Ben" }), at("ZZZZZZ"))).status).toBe(404);
    });

    it("asks for an account where the host did not let guests in", async () => {
        const { code } = await opened(false);
        expect((await join(post({ name: "Ana" }), at(code))).status).toBe(401);
        state.user = { id: "other", name: "Eve" };
        state.permitted = false;
        expect((await join(post({ name: "Ana" }), at(code))).status).toBe(403);
    });

    it("stops reading a body that never said how long it is", async () => {
        const { code } = await opened();
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                sent += 1_000;
                controller.enqueue(new Uint8Array(1_000).fill(32));
            }
        });
        const request = new Request("http://localhost/api", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            duplex: "half"
        } as RequestInit);
        expect((await join(request, at(code))).status).toBe(400);
        expect(sent).toBeLessThan(20_000);
    });

    it("shows a question's image only to a seat of its match", async () => {
        state.image = "data:image/png;base64,AAAA";
        const { code, token } = await opened();
        const ana = await seated(code, "Ana");
        await act(post({ token, action: { type: "start" } }), at(code));
        const asked = async (query: string) => {
            const params = Promise.resolve({ code, index: "0" });
            return (await image(new Request(`http://localhost/api${query}`), { params })).status;
        };
        expect(await asked("")).toBe(400);
        expect(await asked(`?token=${"f".repeat(32)}`)).toBe(404);
        expect(await asked(`?token=${ana}`)).toBe(200);
    });

    it("frees the seat of a player who leaves, for the next one", async () => {
        state.user = { id: "owner", name: "Olga" };
        const response = await open(post({ kind: "three", play: true, guests: true }));
        const { code } = (await response.json()) as { code: string };
        const ana = await seated(code, "Ana");
        const seat = async () =>
            (await held(new Request(`http://localhost/api?token=${ana}`), at(code))).status;
        expect((await join(post({ name: "Ben" }), at(code))).status).toBe(409);
        expect(await seat()).toBe(200);
        expect((await act(post({ token: ana, action: { type: "leave" } }), at(code))).status).toBe(
            200
        );
        expect(await seat()).toBe(404);
        expect((await join(post({ name: "Ben" }), at(code))).status).toBe(200);
    });

    it("forgets a match nobody plays, without waiting for the next one", async () => {
        vi.useFakeTimers();
        const { code } = await opened();
        vi.advanceTimersByTime(store.IDLE_MS - 1_000);
        expect(store.matchInfo(code)).not.toBeNull();
        vi.advanceTimersByTime(2_000);
        expect(store.matchInfo(code)).toBeNull();
    });

    it("holds only so much in images, an abandoned match making way", () => {
        vi.useFakeTimers();
        // Its length is all that is read of it, so nothing this big is allocated
        const image = { length: store.MAX_HELD_CHARS * 0.6 } as unknown as string;
        const question = { text: "Q", options: ["a", "b"], correct: [0], seconds: 20, image };
        const start = (ownerId: string) =>
            store.openMatch({
                kind: "quiz",
                ownerId,
                quiz: { title: "T", questions: [question] },
                guests: true,
                playAs: null
            });
        const first = start("one")!;
        expect(start("two")).toBeNull();
        vi.advanceTimersByTime(store.ABANDONED_MS + 1_000);
        expect(start("two")).not.toBeNull();
        expect(store.matchInfo(first.code)).toBeNull();
    });

    it("tells the room about a burst of answers once, and a closed question at once", () => {
        vi.useFakeTimers();
        const question = { text: "Q", options: ["a", "b"], correct: [0], seconds: 20, image: null };
        const { code, token } = store.openMatch({
            kind: "quiz",
            ownerId: "one",
            quiz: { title: "T", questions: [question] },
            guests: true,
            playAs: null
        })!;
        const seats = ["Ana", "Ben", "Cid"].map(
            (name) => (store.joinByCode(code, name) as { token: string }).token
        );
        store.actInMatch(code, token, { type: "start" });
        vi.advanceTimersByTime(1_000);
        const phases: string[] = [];
        store.watchMatch(
            code,
            token,
            (event) => void phases.push(event.type === "view" ? event.view.phase : event.type),
            () => undefined
        );
        const answer = (seat: number) =>
            store.actInMatch(code, seats[seat]!, { type: "answer", choice: 0 });
        answer(0);
        vi.advanceTimersByTime(100);
        answer(1);
        vi.advanceTimersByTime(200);
        expect(phases).toEqual(["question"]);
        answer(2);
        vi.advanceTimersByTime(60);
        expect(phases).toEqual(["question", "reveal"]);
        vi.advanceTimersByTime(1_000);
        expect(phases).toHaveLength(2);
    });

    it("limits joining, and refuses a body a plain form could send", async () => {
        const { code } = await opened();
        expect((await join(post({ name: "Ana" }, "text/plain"), at(code))).status).toBe(400);
        state.limited = true;
        expect((await join(post({ name: "Ana" }), at(code))).status).toBe(429);
    });

    it("takes one answer from a seat, and nothing from a made-up token", async () => {
        const { code, token } = await opened();
        const ana = await seated(code, "Ana");
        await seated(code, "Ben");
        const send = (held: string, action: unknown) =>
            act(post({ token: held, action }), at(code));
        expect((await send(ana, { type: "start" })).status).toBe(409);
        expect((await send(token, { type: "start" })).status).toBe(200);
        expect((await send(ana, { type: "answer", choice: 1 })).status).toBe(200);
        expect((await send(ana, { type: "answer", choice: 0 })).status).toBe(409);
        expect((await send("0".repeat(32), { type: "answer", choice: 1 })).status).toBe(404);
        // A score is not something a phone can send
        expect((await send(ana, { type: "answer", choice: 1, score: 9999 })).status).toBe(400);
    });

    it("limits how fast one seat may act", async () => {
        const { code, token } = await opened();
        const statuses: number[] = [];
        for (let turn = 0; turn < 12; turn++) {
            const sent = await act(
                post({ token, action: { type: "next", phase: "question", index: 0 } }),
                at(code)
            );
            statuses.push(sent.status);
        }
        expect(statuses).toContain(429);
    });

    it("streams a seat its own view without the right answer", async () => {
        const { code, token } = await opened();
        const ana = await seated(code, "Ana");
        await act(post({ token, action: { type: "start" } }), at(code));
        const url = `http://localhost/api?token=${ana}`;
        const response = await stream(new Request(url), at(code));
        const reader = response.body!.getReader();
        let text = "";
        while (!text.includes("data:"))
            text += new TextDecoder().decode((await reader.read()).value);
        await reader.cancel();
        expect(text).toContain('"phase":"question"');
        expect(text).toContain('"correct":null');
        const stranger = new Request(`http://localhost/api?token=${"f".repeat(32)}`);
        expect((await stream(stranger, at(code))).status).toBe(404);
    });
});
