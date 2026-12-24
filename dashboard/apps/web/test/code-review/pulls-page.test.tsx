// @vitest-environment jsdom

/**
 * The Pull requests page as somebody uses it: another page never repeats a row,
 * a long list draws only what is on screen, a running review is asked after
 * through a route, and "Open run" lands on that run.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { ReviewPull } from "@/lib/code-review/pull-requests";
import type { AgentRunView } from "@/lib/agents/agent-run-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ list: vi.fn(), resolve: vi.fn() }));
vi.mock("next/navigation", () => ({
    usePathname: () => "/polar/code-review/pulls",
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/app/(app)/polar/code-review/pulls/actions", () => ({
    listReviewPullsAction: mocks.list,
    pausePullAction: vi.fn(),
    resolveThreadsAction: mocks.resolve,
    reviewPullAction: vi.fn()
}));
vi.mock("@/app/(app)/automations/code-review/actions", () => ({
    cancelRunAction: vi.fn(),
    setAgentPauseAction: vi.fn(),
    startRunAction: vi.fn()
}));

import { PullsList } from "@/app/(app)/polar/code-review/pulls/pulls-list";
import { RunsView } from "@/app/(app)/automations/code-review/runs/runs-view";

const REPO = "019283f0-0000-7000-8000-000000000001";
const pull = (number: number, change: Partial<ReviewPull> = {}): ReviewPull => ({
    repoId: REPO,
    repoFullName: "acme/api",
    number,
    title: `Change ${number}`,
    author: "octocat",
    draft: false,
    fromFork: false,
    updatedAt: "2026-01-02T00:00:00Z",
    headSha: "abcdef1234",
    run: null,
    reviewedSha: null,
    paused: false,
    ...change
});
const show = () =>
    render(<PullsList repos={[{ id: REPO, repoFullName: "acme/api" }]} canManage />, {
        wrapper: MessagesWrapper
    });

const scrolled = vi.fn();
beforeEach(() => {
    Element.prototype.scrollIntoView = scrolled;
    // jsdom lays nothing out, and a row measured at nothing never fills the screen.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the pull requests list", () => {
    it("keeps the newer copy of a pull request the next page repeats", async () => {
        mocks.list
            .mockResolvedValueOnce({
                rows: [pull(1), pull(2)],
                next: "acme/api#2",
                unreachable: []
            })
            .mockResolvedValueOnce({
                rows: [pull(2, { title: "Renamed" }), pull(3)],
                next: null,
                unreachable: []
            });
        show();
        fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
        expect(await screen.findByText("Change 3")).toBeTruthy();
        expect(screen.getAllByRole("listitem")).toHaveLength(3);
        expect(screen.getByText("Renamed")).toBeTruthy();
        expect(screen.queryByText("Change 2")).toBeNull();
    });

    it("draws only part of a long list", async () => {
        mocks.list.mockResolvedValue({
            rows: Array.from({ length: 500 }, (_, index) => pull(index + 1)),
            next: null,
            unreachable: []
        });
        show();
        await screen.findByText("Change 1");
        const drawn = screen.getAllByRole("listitem");
        expect(drawn.length).toBeLessThan(100);
        expect(drawn[0]!.getAttribute("aria-setsize")).toBe("500");
    });

    it("asks after a running review through the route", async () => {
        vi.useFakeTimers();
        mocks.list.mockResolvedValue({
            rows: [pull(7, { run: { id: "run1", state: "running", reason: null } })],
            next: null,
            unreachable: []
        });
        const state = {
            repoId: REPO,
            number: 7,
            run: { id: "run1", state: "succeeded", reason: null },
            reviewedSha: "abcdef1234"
        };
        const ask = vi.fn(
            async (_url: string) => new Response(JSON.stringify({ value: { states: [state] } }))
        );
        vi.stubGlobal("fetch", ask);
        show();
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(screen.getByText("Running")).toBeTruthy();
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(ask.mock.calls[0]![0]).toBe(`/api/code-review/pulls?pulls=${REPO}.7`);
        expect(screen.getByText("Completed")).toBeTruthy();
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(ask).toHaveBeenCalledTimes(1);
    });

    it("says how many threads were resolved when only some were", async () => {
        mocks.list.mockResolvedValue({
            rows: [pull(1, { reviewedSha: "abcdef1234" })],
            next: null,
            unreachable: []
        });
        mocks.resolve.mockResolvedValue({ resolved: 3, total: 5 });
        show();
        fireEvent.click(await screen.findByRole("button", { name: "Resolve threads" }));
        await waitFor(() =>
            expect(screen.getByRole("status").textContent).toContain("3 of 5 threads resolved")
        );
    });
});

describe("the runs page opened on one run", () => {
    const run = (id: string): AgentRunView => ({
        id,
        repoId: REPO,
        repoFullName: `acme/${id}`,
        trigger: "manual",
        execution: "server",
        state: "succeeded",
        mode: "Review",
        model: "model",
        issueNumber: null,
        prNumber: 7,
        githubRunId: null,
        containerId: null,
        startedAt: null,
        finishedAt: null,
        tokensIn: null,
        tokensOut: null,
        error: null,
        gateSteps: [],
        createdAt: new Date(0)
    });

    it("marks that run, brings it into view and leaves the others alone", () => {
        const { container } = render(
            <RunsView
                runs={[run("one"), run("two")]}
                selectedId="two"
                repos={[]}
                pause={null}
                canManage={false}
            />,
            { wrapper: MessagesWrapper }
        );
        const marked = container.querySelectorAll("[aria-current=true]");
        expect(marked).toHaveLength(1);
        expect(marked[0]!.textContent).toContain("acme/two");
        expect(document.activeElement).toBe(marked[0]);
        expect(scrolled).toHaveBeenCalledTimes(1);
    });
});
