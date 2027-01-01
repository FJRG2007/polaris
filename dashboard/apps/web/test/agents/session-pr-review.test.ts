/** A verdict on a pull request goes out as the person, never as Polaris's App. */

import { afterEach, describe, expect, it, vi } from "vitest";

const own = vi.hoisted(() => ({ token: null as string | null }));

vi.mock("@/lib/github-access", () => ({ githubTokenForUser: async () => own.token }));
vi.mock("@/lib/agents/session-review", () => ({
    pullRequestToken: async () => own.token ?? "app-token"
}));
vi.mock("@/lib/agents/session-pr-timeline", () => ({ forgetTimeline: vi.fn() }));

import { submitPullReview } from "@/lib/agents/session-pr-review";
import type { SessionView } from "@/lib/agents/session-service";

const session = {
    id: "0190a0f0-0000-7000-8000-000000000001",
    repoFullName: "acme/app",
    pullRequest: { number: 7 }
} as unknown as SessionView;

const send = (event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT") =>
    submitPullReview(session, "user-1", { event, body: "Fine", comments: [] });

describe("reviewing a session's pull request", () => {
    afterEach(() => {
        own.token = null;
        vi.unstubAllGlobals();
    });

    it("refuses a verdict without the person's own account, and lets a comment through", async () => {
        const fetched = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
        vi.stubGlobal("fetch", fetched);
        expect(await send("APPROVE")).toEqual({ ok: false, problem: "notYours" });
        expect(await send("REQUEST_CHANGES")).toEqual({ ok: false, problem: "notYours" });
        expect(fetched).not.toHaveBeenCalled();
        expect(await send("COMMENT")).toEqual({ ok: true });
    });

    it("approves with the person's own account", async () => {
        own.token = "own-token";
        const fetched = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
        vi.stubGlobal("fetch", fetched);
        expect(await send("APPROVE")).toEqual({ ok: true });
        const headers = fetched.mock.calls[0]![1]!.headers as Record<string, string>;
        expect(headers.Authorization).toBe("Bearer own-token");
    });
});
