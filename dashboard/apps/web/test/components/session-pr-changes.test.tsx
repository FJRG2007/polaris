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

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/components/agents/sessions/actions", () => ({
    autoMergeSessionPullAction: (input: unknown) => auto(input),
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
                entries: [],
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
        fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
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
});
