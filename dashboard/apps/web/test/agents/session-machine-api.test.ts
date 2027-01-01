/**
 * The ports and copy endpoints of a session's machine: the key's scope, the
 * body's bounds, the sessions a copy is refused for, and that the machine is
 * saved once however many copies were asked for. Saving and starting a real
 * machine needs Docker and is not exercised here.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn(),
    rateLimit: vi.fn(),
    sessionFor: vi.fn(),
    ports: vi.fn(),
    prepare: vi.fn(),
    run: vi.fn(),
    start: vi.fn(),
    say: vi.fn(),
    audit: vi.fn()
}));
const later = vi.hoisted(() => [] as Array<() => unknown>);

vi.mock("next/server", () => ({ after: (work: () => unknown) => void later.push(work) }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: mocks.authenticate }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: <T>(handler: T) => handler }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: mocks.audit }));
vi.mock("@/lib/agents/session-service", () => {
    class SessionRefusal extends Error {}
    return {
        SessionRefusal,
        getSession: mocks.sessionFor,
        addSessionMessage: mocks.say,
        readableFailure: () => "failed"
    };
});
vi.mock("@/lib/agents/session-preview", () => ({ sessionPreviewPorts: mocks.ports }));
vi.mock("@/lib/agents/session-machine", () => {
    class SessionMachineError extends Error {
        constructor(readonly problem: string) {
            super(problem);
        }
    }
    return { SessionMachineError };
});
vi.mock("@/lib/agents/session-api", () => ({ startAgentSession: mocks.start }));
vi.mock("@/lib/agents/session-fork", () => ({ forkBaseRef: () => "work" }));
vi.mock("@/lib/agents/machine/saved", () => ({ prepareSave: mocks.prepare }));
vi.mock("@/lib/agents/machine/saved-image", () => ({
    startingFrom: (_id: string, work: () => unknown) => work()
}));
vi.mock("@/lib/agents/session-api-http", async (original) => ({
    ...(await original<typeof import("@/lib/agents/session-api-http")>()),
    sessionFor: mocks.sessionFor
}));

const ports = await import("@/app/api/v1/sessions/[id]/ports/route");
const copy = await import("@/app/api/v1/sessions/[id]/copy/route");

const segment = { params: Promise.resolve({ id: "s1" }) };
const session = {
    id: "s1",
    repoId: "r1",
    repoFullName: "acme/site",
    hostId: null,
    title: "Task",
    cli: "claude"
};
const post = (body: unknown) =>
    copy.POST(
        new Request("http://polaris.test/api/v1/sessions/s1/copy", {
            method: "POST",
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" }
        }),
        segment
    );

beforeEach(() => {
    vi.clearAllMocks();
    later.length = 0;
    mocks.authenticate.mockResolvedValue({ userId: "u1", keyId: "k1", scopes: ["agents.manage"] });
    mocks.rateLimit.mockResolvedValue({ ok: true, remaining: 1, retryAfterMs: 0 });
    mocks.sessionFor.mockResolvedValue(session);
    mocks.prepare.mockResolvedValue({ id: "image-1", run: mocks.run });
    mocks.run.mockResolvedValue(true);
    mocks.start.mockResolvedValue({});
    mocks.say.mockResolvedValue(undefined);
    mocks.audit.mockResolvedValue(undefined);
});

describe("GET /api/v1/sessions/{id}/ports", () => {
    const get = () =>
        ports.GET(new Request("http://polaris.test/api/v1/sessions/s1/ports"), segment);

    it("answers the open and the inside ports", async () => {
        mocks.ports.mockResolvedValue({ kind: "ports", open: [3000], inside: [5432] });
        const response = await get();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ open: [3000], inside: [5432] });
    });

    it("refuses a key without the scope before the machine is read", async () => {
        mocks.authenticate.mockResolvedValue({ userId: "u1", keyId: "k1", scopes: [] });
        expect((await get()).status).toBe(403);
        expect(mocks.ports).not.toHaveBeenCalled();
    });

    it("says a session with no machine here is unavailable", async () => {
        mocks.ports.mockResolvedValue({ kind: "none" });
        expect((await get()).status).toBe(409);
    });
});

describe("POST /api/v1/sessions/{id}/copy", () => {
    it("saves once and starts each copy with the task", async () => {
        const response = await post({ count: 2, prompt: "Try it" });
        expect(response.status).toBe(202);
        for (const work of later) await work();
        expect(mocks.run).toHaveBeenCalledTimes(1);
        expect(mocks.start).toHaveBeenCalledTimes(2);
        expect(mocks.start.mock.calls[0]?.[1]).toMatchObject({
            repo: "acme/site",
            prompt: "Try it",
            baseRef: "work"
        });
    });

    it("refuses more than five and an unknown field, saving nothing", async () => {
        expect((await post({ count: 6, prompt: "Try it" })).status).toBe(400);
        expect((await post({ prompt: "Try it", host: "elsewhere" })).status).toBe(400);
        expect(mocks.prepare).not.toHaveBeenCalled();
    });

    it("starts nothing and says so when the machine cannot be saved", async () => {
        mocks.run.mockResolvedValue(false);
        await post({ count: 2, prompt: "Try it" });
        for (const work of later) await work();
        expect(mocks.start).not.toHaveBeenCalled();
        expect(mocks.say).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["no repository", { repoId: null }],
        ["another server", { hostId: "h1" }]
    ])("does not copy a session on %s", async (_name, change) => {
        mocks.sessionFor.mockResolvedValue({ ...session, ...change });
        expect((await post({ prompt: "Try it" })).status).toBeGreaterThanOrEqual(400);
        expect(mocks.prepare).not.toHaveBeenCalled();
    });
});
