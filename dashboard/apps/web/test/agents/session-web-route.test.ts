// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const sessionForToken = vi.fn();
const readPage = vi.fn();
const searchWeb = vi.fn();
const rateLimit = vi.fn();
const sessionStarter = vi.fn();
const polarLockdownOn = vi.fn();

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/session-service", () => ({
    sessionForToken: (token: string) => sessionForToken(token),
    sessionStarter: (id: string) => sessionStarter(id)
}));
vi.mock("@polaris/auth", () => ({ polarLockdownOn: (userId: string) => polarLockdownOn(userId) }));
vi.mock("@/lib/polar/web", () => ({
    readPage: (...args: unknown[]) => readPage(...args),
    searchWeb: (...args: unknown[]) => searchWeb(...args)
}));
vi.mock("@/lib/agents/session-hook-ingest", () => ({
    hookBearer: (request: Request) =>
        (request.headers.get("authorization") ?? "").replace(/^Bearer /, "")
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: (...args: unknown[]) => rateLimit(...args)
}));

const { POST } = await import("@/app/api/agents/sessions/[id]/web/route");

function post(body: unknown, token = "good-token") {
    return POST(
        new Request("https://polaris.example/api/agents/sessions/s1/web", {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: typeof body === "string" ? body : JSON.stringify(body)
        }),
        { params: Promise.resolve({ id: "s1" }) }
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    sessionForToken.mockImplementation(async (token: string) =>
        token === "good-token" ? { id: "s1" } : null
    );
    rateLimit.mockResolvedValue({ ok: true, retryAfterMs: 0 });
    sessionStarter.mockResolvedValue("u1");
    polarLockdownOn.mockResolvedValue(false);
});

describe("POST /api/agents/sessions/:id/web", () => {
    it("refuses another session's token or none", async () => {
        expect((await post({ kind: "search", query: "rust" }, "bad")).status).toBe(401);
        sessionForToken.mockResolvedValueOnce({ id: "other" });
        expect((await post({ kind: "search", query: "rust" })).status).toBe(401);
        expect(searchWeb).not.toHaveBeenCalled();
    });

    it("reads a page through the guarded reader, from the offset asked", async () => {
        readPage.mockResolvedValue({
            ok: true,
            url: "https://a.example/",
            title: "A",
            text: "body",
            truncated: true,
            next: 40_000
        });
        const response = await post({ kind: "fetch", url: "https://a.example/", offset: 20_000 });
        expect(readPage).toHaveBeenCalledWith("https://a.example/", { offset: 20_000 });
        expect(await response.json()).toEqual({
            ok: true,
            url: "https://a.example/",
            title: "A",
            text: "body",
            next: 40_000
        });
        readPage.mockResolvedValue({
            ok: false,
            url: "http://10.0.0.1/",
            text: "That page could not be reached from here, or it is not a public address."
        });
        expect(await (await post({ kind: "fetch", url: "http://10.0.0.1/" })).json()).toEqual({
            ok: false,
            text: "That page could not be reached from here, or it is not a public address."
        });
    });

    it("searches, and says so when the search is down", async () => {
        searchWeb.mockResolvedValueOnce([
            { url: "https://en.wikipedia.org/wiki/Rust", title: "Rust", snippet: "A language" }
        ]);
        expect(await (await post({ kind: "search", query: "rust" })).json()).toEqual({
            ok: true,
            results: [
                { url: "https://en.wikipedia.org/wiki/Rust", title: "Rust", snippet: "A language" }
            ]
        });
        searchWeb.mockResolvedValueOnce(null);
        expect(await (await post({ kind: "search", query: "rust" })).json()).toMatchObject({
            ok: false
        });
    });

    it("refuses what does not read and what goes past the session's ceiling", async () => {
        expect((await post("not json")).status).toBe(400);
        expect((await post({ kind: "fetch", url: "not a url" })).status).toBe(400);
        expect((await post({ kind: "search", query: "x".repeat(20_000) })).status).toBe(413);
        rateLimit.mockResolvedValueOnce({ ok: false, retryAfterMs: 120_000 });
        const limited = await post({ kind: "search", query: "rust" });
        expect(limited.status).toBe(429);
        expect((await limited.json()).text).toContain("2 min");
        expect(rateLimit).toHaveBeenCalledWith(
            "agent-session-web:s1",
            expect.any(Number),
            expect.any(Number)
        );
    });

    it("reads nothing for a session whose starter turned lockdown mode on", async () => {
        polarLockdownOn.mockImplementation(async (userId: string) => userId === "u1");
        const search = await post({ kind: "search", query: "rust" });
        expect(search.status).toBe(403);
        expect((await search.json()).text).toContain("Lockdown mode");
        expect((await post({ kind: "fetch", url: "https://a.example/" })).status).toBe(403);
        expect(searchWeb).not.toHaveBeenCalled();
        expect(readPage).not.toHaveBeenCalled();
    });
});
