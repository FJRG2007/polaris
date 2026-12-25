import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    together: true,
    limited: false
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requirePermission: async () => {
                if (!state.user) throw new Error("redirect");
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
                                  image: null
                              }
                          ]
                      }
                    : null
        }
    }
}));

import * as store from "../../../../arcade/src/lib/party/match-store";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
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
    });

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
            const sent = await act(post({ token, action: { type: "next" } }), at(code));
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
