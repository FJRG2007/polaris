/** Changes in another repository of a session: for whoever started it, and nobody else. */

import { beforeEach, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({
    user: { id: "starter", viewingAs: null },
    commit: vi.fn(async (_session: unknown, _input: unknown) => ({ ok: true }))
}));

vi.mock("@/lib/session", () => ({
    backgroundUser: async () => state.user,
    requirePermission: async () => state.user
}));
vi.mock("@/lib/same-origin", () => ({ sameOrigin: () => true, sameOriginRead: () => true }));
vi.mock("@/lib/agents/session-service", () => ({
    getSession: async () => ({ id: SESSION, ownerId: "starter" })
}));
vi.mock("@/lib/agents/session-extra", () => ({
    extraView: (session: object, repoDir: string) => ({ ...session, repoDir })
}));
vi.mock("@/lib/agents/session-checkout", () => ({
    commitSession: state.commit,
    // Named when the route is read, and not used here.
    gitPaths: vi.fn(),
    searchSession: vi.fn(),
    moveSessionPath: vi.fn(),
    writeSessionFile: vi.fn(),
    switchSessionBranch: vi.fn()
}));

const { POST } = await import("@/app/api/agents/sessions/checkout/[op]/route");

const commit = async () => {
    const input = { message: "Fix it", all: true, amend: false };
    const request = new Request("https://polaris.example/x", {
        method: "POST",
        body: JSON.stringify({ sessionId: SESSION, repo: "other", input })
    });
    const answer = await POST(request, { params: Promise.resolve({ op: "commit" }) });
    return JSON.stringify(await answer.json());
};

beforeEach(() => vi.clearAllMocks());

it("commits in the other repository for the person who started the session", async () => {
    expect(await commit()).toContain('"ok":true');
    expect(state.commit.mock.calls[0]?.[0]).toMatchObject({ repoDir: "other" });
});

it("changes nothing there for anybody else", async () => {
    state.user = { id: "repo-owner", viewingAs: null };
    expect(await commit()).toContain("missing");
    expect(state.commit).not.toHaveBeenCalled();
});
