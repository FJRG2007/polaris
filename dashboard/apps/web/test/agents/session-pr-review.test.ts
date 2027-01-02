/** A verdict on a pull request goes out as the person, never as Polaris's App. */

import { afterEach, describe, expect, it, vi } from "vitest";

const own = vi.hoisted(() => ({ token: null as string | null }));

vi.mock("@/lib/github-access", () => ({ githubTokenForUser: async () => own.token }));
vi.mock("@/lib/agents/session-review", () => ({
    pullRequestToken: async () => own.token ?? "app-token"
}));
vi.mock("@/lib/agents/session-pr-timeline", () => ({ forgetTimeline: vi.fn() }));

import { pullFiles, submitPullReview } from "@/lib/agents/session-pr-review";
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

    it("sends the commit that was read, and says when the pull request moved past it", async () => {
        own.token = "own-token";
        const read = "a".repeat(40);
        const fetched = vi.fn(async (_url: string, init?: RequestInit) =>
            init?.method === "POST"
                ? Response.json({ message: "Validation Failed" }, { status: 422 })
                : Response.json({ head: { sha: "b".repeat(40) } })
        );
        vi.stubGlobal("fetch", fetched);
        const answer = await submitPullReview(session, "user-1", {
            event: "COMMENT",
            body: "Fine",
            comments: [],
            commit: read
        });
        expect(answer).toMatchObject({ ok: false, problem: "moved" });
        expect(JSON.parse(fetched.mock.calls[0]![1]!.body as string).commit_id).toBe(read);
    });

    it.each([
        [300, false],
        [301, true]
    ])("of %i files, says whether any were left out: %s", async (total, more) => {
        own.token = "own-token";
        const rows = Array.from({ length: 100 }, (_, at) => ({
            filename: `src/${at}.ts`,
            status: "modified",
            additions: 1,
            deletions: 0
        }));
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                url.includes("/files")
                    ? Response.json(rows)
                    : Response.json({ head: { sha: "a".repeat(40) }, changed_files: total })
            )
        );
        expect(await pullFiles(session, "user-1")).toMatchObject({
            ok: true,
            more,
            commit: "a".repeat(40)
        });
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
