/** The permission route: its scopes, and that a key answers only its own session's request. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn(),
    session: vi.fn(),
    pending: vi.fn(),
    answer: vi.fn()
}));

vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));
vi.mock("@/lib/agents/session-service", () => {
    class SessionRefusal extends Error {}
    return { SessionRefusal, getSession: mocks.session };
});
vi.mock("@/lib/agents/session-permissions", () => ({
    pendingPermission: mocks.pending,
    answerPermission: mocks.answer
}));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: mocks.authenticate }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: <T>(handler: T) => handler }));

const route = await import("@/app/api/v1/sessions/[id]/permission/route");

const SESSION = "00000000-0000-4000-8000-000000000001";
const REQUEST = "00000000-0000-4000-8000-000000000002";
const segment = { params: Promise.resolve({ id: SESSION }) };
const post = (body: unknown) =>
    route.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify(body) }), segment);

beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({ keyId: "k", userId: "u", scopes: ["agents.read", "agents.manage"] });
    mocks.session.mockResolvedValue({ id: SESSION, state: "waiting" });
    mocks.answer.mockResolvedValue({ ok: true, status: "allow" });
});

describe("the permission route", () => {
    it("refuses a key without agents.manage before answering anything", async () => {
        mocks.authenticate.mockResolvedValue({ keyId: "k", userId: "u", scopes: ["agents.read"] });
        expect((await post({ requestId: REQUEST, choice: "allow" })).status).toBe(403);
        expect(mocks.answer).not.toHaveBeenCalled();
    });

    it("answers only for the session in the address", async () => {
        expect((await post({ requestId: REQUEST, choice: "allow" })).status).toBe(200);
        const canControl = mocks.answer.mock.calls[0]![3] as (id: string) => Promise<boolean>;
        expect(await canControl(SESSION)).toBe(true);
        expect(await canControl("00000000-0000-4000-8000-000000000009")).toBe(false);
    });

    it("refuses a body it does not read", async () => {
        expect((await post({ requestId: "no", choice: "allow" })).status).toBe(400);
    });

    it("says there is nothing to answer for a session that ended", async () => {
        mocks.session.mockResolvedValue({ id: SESSION, state: "stopped" });
        const response = await route.GET(new Request("http://x/api"), segment);
        expect(await response.json()).toEqual({ request: null });
        expect(mocks.pending).not.toHaveBeenCalled();
    });
});
