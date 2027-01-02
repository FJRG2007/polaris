// @vitest-environment jsdom
/**
 * A pull request that still waits for its checks: left to merge by itself,
 * renamed, and its failed check read, all from the session. Fixture data
 * throughout.
 */

import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "@/lib/agents/session-service";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const auto = vi.fn(async (_input: unknown) => ({}));
const edit = vi.fn(async (_input: unknown) => ({}));
const log = vi.fn(async (_input: unknown) => ({ log: "1 failed\nerror: exit code 1" }));

const said = vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/components/agents/sessions/actions", () => ({
    autoMergeSessionPullAction: (input: unknown) => auto(input),
    changePullCommentAction: (input: unknown) => said(input),
    editSessionPullAction: (input: unknown) => edit(input),
    sessionCheckLogAction: (input: unknown) => log(input),
    sessionShipOptionsAction: async () => ({
        options: { branches: ["main", "next"], base: "main", template: "" }
    }),
    sessionReviewerAction: async () => ({}),
    sessionPullTabAction: async () => ({
        view: {
            mergeBlock: "protected",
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
                mergeState: "BLOCKED",
                autoMerge: false,
                checks: {
                    verdict: "failing",
                    passed: 0,
                    failed: 1,
                    pending: 1,
                    list: [{ name: "unit", state: "failed", url: null, job: 345 }]
                },
                entries: [
                    {
                        kind: "comment",
                        id: "IC_1",
                        at: "2026-11-01T12:00:00Z",
                        author: { login: "fixture", bot: false },
                        body: "Looks **close**",
                        url: null,
                        reactions: [{ content: "HEART", count: 1, mine: false }],
                        canEdit: true,
                        canDelete: true
                    }
                ],
                commitsTotal: 0,
                commentsTotal: 0
            }
        }
    })
}));

const { SessionPullTab } = await import("@/components/agents/sessions/session-pr-tab");

const open = () =>
    render(
        withMessages(
            <SessionPullTab
                session={{ id: "s-1", pullRequest: { number: 7 } } as unknown as SessionView}
            />
        )
    );

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("a session's pull request that waits for its checks", () => {
    it("is left for GitHub to merge, on the commit on screen", async () => {
        open();
        fireEvent.click(await screen.findByRole("button", { name: "Merge when ready" }));
        const dialog = await screen.findByRole("dialog");
        const send = [...dialog.querySelectorAll("button")].find(
            (button) => button.textContent === "Merge when ready"
        );
        fireEvent.click(send!);
        await waitFor(() =>
            expect(auto).toHaveBeenCalledWith({
                sessionId: "s-1",
                method: "squash",
                sha: "a".repeat(40)
            })
        );
    });

    it("gets a new title without touching its base", async () => {
        open();
        fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]!);
        fireEvent.change(await screen.findByLabelText("Title *"), {
            target: { value: "A better title" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() =>
            expect(edit).toHaveBeenCalledWith({ sessionId: "s-1", title: "A better title" })
        );
    });

    it("shows what its failed check printed", async () => {
        open();
        fireEvent.click(await screen.findByRole("button", { name: "Show log: unit" }));
        expect(await screen.findByText(/exit code 1/)).toBeTruthy();
        expect(log).toHaveBeenCalledWith({ sessionId: "s-1", job: 345 });
    });

    it("takes a reaction at once, and gives it back when it is refused", async () => {
        open();
        said.mockResolvedValueOnce({ error: "Not allowed here" });
        fireEvent.click(await screen.findByRole("button", { name: "Heart: 1" }));
        expect(said).toHaveBeenCalledWith({
            sessionId: "s-1",
            commentId: "IC_1",
            action: "react",
            content: "HEART"
        });
        expect(await screen.findByText("Not allowed here")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Heart: 1" })).toBeTruthy();
    });

    it("changes what was written", async () => {
        open();
        const edit = await screen.findAllByRole("button", { name: "Edit" });
        fireEvent.click(edit.at(-1)!);
        const box = screen.getByDisplayValue("Looks **close**");
        fireEvent.change(box, { target: { value: "Looks good" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() =>
            expect(said).toHaveBeenCalledWith({
                sessionId: "s-1",
                commentId: "IC_1",
                action: "edit",
                body: "Looks good"
            })
        );
    });
});
