// @vitest-environment jsdom
/**
 * A review comment on the session's pull request can be handed to the agent from
 * the session, without copying it into the composer. Fixture data throughout.
 */

import { withMessages } from "../setup/i18n";
import type { SessionView } from "@/lib/agents/session-service";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const sent = vi.fn(async (_input: unknown) => ({}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/components/agents/sessions/actions", () => ({
    sendReviewCommentsAction: (input: unknown) => sent(input),
    sessionReviewerAction: async () => ({}),
    sessionPullTabAction: async () => ({
        view: {
            mergeBlock: null,
            canReply: true,
            timeline: {
                number: 7,
                url: "https://example.invalid/pull/7",
                title: "Fixture pull request",
                state: "open",
                draft: false,
                headSha: "a".repeat(40),
                sourceBranch: "fixture",
                targetBranch: "main",
                review: null,
                mergeable: "mergeable",
                mergeState: "CLEAN",
                checks: { verdict: "success", passed: 0, failed: 0, pending: 0, list: [] },
                entries: [
                    {
                        kind: "thread",
                        id: "t-1",
                        at: "2027-01-01T00:00:00.000Z",
                        resolved: false,
                        path: "cart.js",
                        line: 3,
                        more: 0,
                        comments: [
                            { id: "c-1", author: "dana", at: "2027-01-01T00:00:00.000Z", body: "Off by one.", url: null }
                        ]
                    }
                ],
                commitsTotal: 0,
                commentsTotal: 1
            }
        }
    })
}));

const { SessionPullTab } = await import("@/components/agents/sessions/session-pr-tab");

afterEach(cleanup);

describe("a review comment in the session's pull request tab", () => {
    it("is sent to the agent with its file and line", async () => {
        const session = { id: "s-1", pullRequest: { number: 7 } } as unknown as SessionView;
        render(withMessages(<SessionPullTab session={session} />));
        fireEvent.click(await screen.findByRole("button", { name: "Send to the agent" }));
        await screen.findByRole("button", { name: "Sent to the agent" });
        await waitFor(() =>
            expect(sent).toHaveBeenCalledWith({
                sessionId: "s-1",
                comments: [{ path: "cart.js", line: 3, side: "new", code: "", body: "Off by one." }]
            })
        );
    });
});
