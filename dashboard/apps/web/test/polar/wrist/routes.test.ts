/**
 * The watch's API: its key opens nothing else, a removed one stops at once,
 * another person's session is not there, and an answer counts once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "00000000-0000-4000-8000-00000000000a";
const MINE = "00000000-0000-4000-8000-000000000001";
const THEIRS = "00000000-0000-4000-8000-000000000002";
const REQUEST = "00000000-0000-4000-8000-000000000003";

/** Token -> what the auth package says of it. */
const keys = new Map<string, { id: string; kind: string; scopes: string[] }>();
let permission = { sessionId: MINE, status: "pending" };

const lock = vi.hoisted(() => ({ closed: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        apiKey: {
            findUnique: async ({ where }: { where: { id: string } }) => {
                const key = [...keys.values()].find((entry) => entry.id === where.id);
                return key ? { kind: key.kind, user: { isAdmin: false, disabledAt: null } } : null;
            }
        },
        agentPermissionRequest: {
            findUnique: async () => permission,
            findFirst: async () => null,
            findMany: async () => [],
            updateMany: async ({ data }: { data: { status: string } }) => {
                if (permission.status !== "pending") return { count: 0 };
                permission = { ...permission, status: data.status };
                return { count: 1 };
            }
        },
        agentSessionMessage: { findFirst: async () => ({ body: "All tests pass." }) }
    }
}));
vi.mock("@polaris/auth", () => ({
    verifyApiKey: async (token: string) => {
        const key = keys.get(token);
        // The package reads a kind it does not know as an ordinary key.
        return key
            ? {
                  ...key,
                  kind: "key",
                  userId: ME,
                  rules: {},
                  clients: { allowedUserAgents: [], deniedUserAgents: [] },
                  clientDeviceKey: null,
                  projectId: null
              }
            : null;
    },
    touchApiKey: async () => {},
    scopesAvailableTo: async () => ["agents.read", "agents.manage"]
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.4", clientUserAgent: async () => "watch" }));
vi.mock("@/lib/network-rules", () => ({ evaluateAccountAccess: async () => ({ allowed: true }) }));
vi.mock("@/lib/device-sessions/device-key", () => ({ isDeviceBlocked: async () => false }));
vi.mock("@/lib/device-sessions/sessions", () => ({ deviceAddressAllows: async () => !lock.closed }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/api-usage/recorder", () => ({ noteKeyCall: () => {} }));
vi.mock("@/lib/agents/session-live", () => ({ touchSession: () => {}, subscribeSession: () => () => {} }));
vi.mock("@/lib/agents/session-queue", () => ({ cancelQueued: async () => false, sweepSessionQueue: async () => 0 }));
vi.mock("@/lib/agents/session-runtime", () => ({ stopSession: async () => null }));
vi.mock("@/lib/agents/session-api", () => ({ promptAgentSession: async () => {}, startAgentSession: async () => ({}) }));
vi.mock("@/lib/polar/plan-usage/service", () => ({ planUsageFor: async () => [] }));
vi.mock("@/lib/agents/session-service", () => {
    class SessionRefusal extends Error {}
    const view = {
        id: MINE,
        title: "Fix the tests",
        state: "waiting",
        turnFailed: false,
        repoFullName: "acme/web",
        repoId: null,
        detail: "",
        error: null,
        createdAt: "2027-01-01T10:00:00Z",
        lastEventAt: null
    };
    return {
        SessionRefusal,
        getSession: async (id: string, owner: string) => (id === MINE && owner === ME ? view : null),
        listSessions: async () => [view],
        addSessionMessage: async () => {}
    };
});

const { authenticateApiKey } = await import("@/lib/api-key-auth");
const home = await import("@/app/api/v1/watch/home/route");
const agent = await import("@/app/api/v1/watch/agents/[id]/route");
const decision = await import("@/app/api/v1/watch/agents/[id]/decision/route");

function ask(token: string, init: RequestInit & { headers?: Record<string, string> } = {}): Request {
    return new Request("https://polaris.example/api/v1/watch/home", {
        ...init,
        headers: { authorization: `Bearer ${token}`, ...init.headers }
    });
}
const of = (id: string) => ({ params: Promise.resolve({ id }) });
const decide = (choice: string, id = MINE) =>
    decision.POST(ask("plk_watch", { method: "POST", body: JSON.stringify({ requestId: REQUEST, choice }) }), of(id));

beforeEach(() => {
    lock.closed = false;
    keys.clear();
    keys.set("plk_watch", { id: "k1", kind: "watch", scopes: [] });
    keys.set("plk_other", { id: "k2", kind: "key", scopes: ["agents.read"] });
    permission = { sessionId: MINE, status: "pending" };
});

describe("the watch's credential", () => {
    it("answers to the address lock", async () => {
        lock.closed = true;
        expect((await home.GET(ask("plk_watch"))).status).toBe(401);
    });

    it("opens no other API route", async () => {
        expect(await authenticateApiKey(ask("plk_watch"))).toBeNull();
        expect(await authenticateApiKey(ask("plk_other"))).not.toBeNull();
    });

    it("is the only key the watch routes take", async () => {
        expect((await home.GET(ask("plk_other"))).status).toBe(401);
        expect((await home.GET(ask("plk_watch"))).status).toBe(200);
    });

    it("stops at once when the watch is removed", async () => {
        keys.delete("plk_watch");
        expect((await home.GET(ask("plk_watch"))).status).toBe(401);
    });

    it("answers an unchanged read with no body", async () => {
        const first = await home.GET(ask("plk_watch"));
        const again = await home.GET(ask("plk_watch", { headers: { "if-none-match": first.headers.get("etag")! } }));
        expect(again.status).toBe(304);
    });

    it("does not find another person's session", async () => {
        expect((await agent.GET(ask("plk_watch"), of(THEIRS))).status).toBe(404);
        expect((await decide("allow", THEIRS)).status).toBe(404);
        expect(permission.status).toBe("pending");
    });
});

describe("answering a permission prompt", () => {
    it("counts once: the same answer again is fine, another one is refused", async () => {
        expect((await decide("allow")).status).toBe(200);
        expect((await decide("allow")).status).toBe(200);
        const other = await decide("deny");
        expect(other.status).toBe(409);
        expect(await other.json()).toEqual({ error: "answered" });
    });

    it("says when it expired", async () => {
        permission = { sessionId: MINE, status: "expired" };
        expect(await (await decide("allow")).json()).toEqual({ error: "expired" });
    });

    it("refuses a request that belongs to another session", async () => {
        permission = { sessionId: THEIRS, status: "pending" };
        expect((await decide("allow")).status).toBe(409);
        expect(permission.status).toBe("pending");
    });
});
