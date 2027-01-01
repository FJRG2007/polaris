/** Ready-made quizzes: built from the bank in the reader's language, and opened
 *  or handed over like a quiz of one's own. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ user: null as null | { id: string; name: string } }));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: async () => {
                if (!state.user) throw new Error("redirect");
                return state.user;
            },
            requirePermission: async () => {
                if (!state.user) throw new Error("redirect");
                return state.user;
            },
            sessionCan: async () => true
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }
    }
}));
vi.mock("@polaris/db", () => ({
    prisma: { arcadeQuiz: { findFirst: async () => null, findMany: async () => [] } }
}));

import { quizSchema } from "../../../../arcade/src/lib/party/schema";
import { BANKS } from "../../../../arcade/src/lib/party/trivia/bank";
import { readyQuiz } from "../../../../arcade/src/lib/party/trivia/bank/ready-made";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
import { GET as quizzes } from "../../../../arcade/src/routes/api/arcade/quizzes/route";

const post = (body: unknown) =>
    new Request("http://localhost/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });

beforeEach(() => void (state.user = { id: "owner", name: "Olga" }));

describe("a ready-made quiz", () => {
    it("asks the chosen categories in the reader's language, the right answer kept", () => {
        const quiz = readyQuiz("es-ES", {
            categories: ["sports", "history"],
            count: 20,
            title: "Mix"
        });
        expect(quizSchema.safeParse(quiz).success).toBe(true);
        expect(quiz.questions).toHaveLength(20);
        const spanish = [...BANKS["es-ES"].sports, ...BANKS["es-ES"].history];
        for (const question of quiz.questions) {
            const stored = spanish.find((each) => each.question === question.text);
            expect(stored).toBeDefined();
            expect(question.options[question.correct[0]!]).toBe(stored!.options[0]);
        }
        // Both categories, about evenly
        const sports = quiz.questions.filter((q) =>
            BANKS["es-ES"].sports.some((s) => s.question === q.text)
        );
        expect(sports.length).toBe(10);
    });

    it("falls back to English, and never repeats a question", () => {
        const quiz = readyQuiz("fr-FR", { categories: ["science"], count: 30, title: "S" });
        const texts = quiz.questions.map((q) => q.text);
        expect(new Set(texts).size).toBe(texts.length);
        expect(texts.every((text) => BANKS["en-US"].science.some((s) => s.question === text))).toBe(
            true
        );
    });

    it("opens a match from the server, with no quiz of one's own", async () => {
        const body = { kind: "quiz", play: false, guests: false, locale: "en-US" };
        const ready = { categories: ["geography"], count: 10, title: "Geography" };
        const response = await open(post({ ...body, ready }));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ code: expect.any(String) });
        expect((await open(post({ ...body, kind: "trivia", ready }))).status).toBe(400);
        expect(
            (await open(post({ ...body, ready: { ...ready, categories: ["cooking"] } }))).status
        ).toBe(400);
    });

    it("is handed over to play on this device", async () => {
        const url =
            "http://localhost/api/arcade/quizzes?ready=sports,general&count=10&title=Mix&locale=es-ES";
        const response = await quizzes(new Request(url));
        expect(response.status).toBe(200);
        const { quiz } = (await response.json()) as { quiz: unknown };
        expect(quizSchema.safeParse(quiz).success).toBe(true);
        const bad = await quizzes(
            new Request("http://localhost/api/arcade/quizzes?ready=&count=10&title=x")
        );
        expect(bad.status).toBe(400);
    });
});
