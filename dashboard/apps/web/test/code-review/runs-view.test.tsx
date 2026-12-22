// @vitest-environment jsdom

/**
 * The runs of code review on screen: a wall of the same failure is one sentence
 * with the button that fixes it, what the provider said waits behind the
 * details, and a run can be started again from its line.
 */

import type { ComponentProps } from "react";
import { MessagesWrapper } from "../setup/i18n";
import type { ReviewRun } from "@/lib/code-review/run-list";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    reviewRuns: vi.fn(),
    retry: vi.fn(async () => ({ runId: "run-new" }) as { runId?: string; error?: string })
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: () => {}, push: mocks.push }),
    usePathname: () => "/polar/settings/code-review/runs"
}));
vi.mock("@/components/polar/polar-state", () => ({ usePolarAllowed: () => true }));
vi.mock("@/app/(app)/polar/settings/code-review/agent-polls", () => ({
    reviewRuns: mocks.reviewRuns
}));
vi.mock("@/app/(app)/polar/settings/code-review/agent-actions", () => ({
    cancelRunAction: vi.fn(),
    retryRunAction: mocks.retry,
    setAgentPauseAction: vi.fn(),
    startRunAction: vi.fn()
}));

import { RunsView } from "@/app/(app)/polar/settings/code-review/runs/runs-view";

const run = (id: string, over: Partial<ReviewRun> = {}): ReviewRun => ({
    id,
    repoId: "repo-1",
    repoFullName: "acme/app",
    trigger: "pr.opened",
    execution: "server",
    poolName: null,
    state: "succeeded",
    model: "Fixture Model",
    accountName: "Work key",
    provider: { name: "OpenRouter", topUpUrl: "https://provider.example/credits" },
    number: 7,
    isPull: true,
    title: "Add the export button",
    githubRunId: null,
    createdAt: "2026-12-22T10:00:00.000Z",
    startedAt: "2026-12-22T10:00:00.000Z",
    finishedAt: "2026-12-22T10:03:12.000Z",
    failureKind: null,
    error: null,
    gateSteps: [],
    ...over
});
const broke = (id: string) =>
    run(id, {
        state: "failed",
        failureKind: "provider-billing",
        error: "**The whole provider message**"
    });

const show = (props: Partial<ComponentProps<typeof RunsView>> = {}) =>
    render(
        <RunsView
            repos={[{ id: "repo-1", name: "acme/app" }]}
            pause={null}
            canManage
            runId={null}
            {...props}
        />,
        { wrapper: MessagesWrapper }
    );

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the runs", () => {
    it("says what a run was about, where it ran, for how long and on which account", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [run("a")], next: null });
        show();
        const link = (await screen.findByText("Add the export button")).closest("a");
        expect(link?.getAttribute("href")).toBe("https://github.com/acme/app/pull/7");
        expect(link?.textContent).toContain("#7");
        // Once in its column, once in the line a narrow screen reads instead.
        expect(screen.getAllByText("This server")).toHaveLength(2);
        expect(screen.getAllByText("3 min 12 sec")).toHaveLength(2);
        expect(screen.getByText("Work key")).toBeTruthy();
        expect(screen.getAllByText("Succeeded").length).toBeGreaterThan(0);
    });

    it("opens the job that ran it on a narrow screen too", async () => {
        mocks.reviewRuns.mockResolvedValue({
            items: [run("j", { execution: "actions", githubRunId: "42" })],
            next: null
        });
        show();
        const jobs = await screen.findAllByTitle("Open the job that ran this");
        expect(jobs.map((job) => job.getAttribute("href"))).toEqual(
            Array(2).fill("https://github.com/acme/app/actions/runs/42")
        );
        expect(jobs[0]!.closest(".lg\\:hidden")).toBeTruthy();
    });

    it("folds the same failure into one sentence with its fix, the message kept apart", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [broke("b"), broke("c")], next: null });
        show();
        const sentence = "2 runs failed: Out of credit on OpenRouter.";
        await screen.findByText(sentence);
        expect(screen.getByText("Top up").closest("a")?.getAttribute("href")).toBe(
            "https://provider.example/credits"
        );
        expect(screen.queryByText("The whole provider message")).toBeNull();
        fireEvent.click(screen.getByText(sentence));
        expect(await screen.findAllByText("Add the export button")).toHaveLength(2);
        fireEvent.click(screen.getAllByLabelText("Show details")[0]!);
        expect((await screen.findByText("The whole provider message")).tagName).toBe("STRONG");
        fireEvent.click(screen.getByText(sentence));
        await waitFor(() => expect(screen.queryByText("Add the export button")).toBeNull());
    });

    it("does a failed run again, and says why when it cannot", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [broke("d")], next: null });
        mocks.retry.mockResolvedValueOnce({ error: "No provider is connected." });
        show();
        await screen.findByText("Out of credit on OpenRouter.");
        fireEvent.click(screen.getByLabelText("Retry"));
        expect(mocks.retry).toHaveBeenCalledWith({ runId: "d" });
        expect((await screen.findByRole("alert")).textContent).toBe("No provider is connected.");
    });

    it("offers no action to somebody who may only read", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [broke("e")], next: null });
        show({ canManage: false });
        await screen.findByText("Out of credit on OpenRouter.");
        expect(screen.queryByText("Top up")).toBeNull();
        expect(screen.queryByLabelText("Retry")).toBeNull();
        expect(screen.queryByText("Start a run")).toBeNull();
    });

    it("opens a notification's run alone, with its details", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [broke("f")], next: null });
        show({ runId: "f" });
        expect(await screen.findByText("The whole provider message")).toBeTruthy();
        expect(mocks.reviewRuns).toHaveBeenCalledWith(expect.objectContaining({ runId: "f" }));
        expect(screen.getByText("Show every run").getAttribute("href")).toBe(
            "/polar/settings/code-review/runs"
        );
    });

    it("goes to the run a retry started from a run shown alone", async () => {
        mocks.reviewRuns.mockResolvedValue({ items: [broke("h")], next: null });
        show({ runId: "h" });
        fireEvent.click(await screen.findByLabelText("Retry"));
        await waitFor(() =>
            expect(mocks.push).toHaveBeenCalledWith("/polar/settings/code-review/runs?run=run-new")
        );
        fireEvent.click(screen.getByLabelText("Retry"));
        expect(mocks.retry).toHaveBeenCalledTimes(1);
    });

    it("keeps saying there are no runs while it looks again", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            mocks.reviewRuns.mockResolvedValue({ items: [], next: null });
            const { container } = show({ runId: "i" });
            const gone = await screen.findByText("That run is no longer here");
            mocks.reviewRuns.mockReturnValue(new Promise(() => {}));
            const before = mocks.reviewRuns.mock.calls.length;
            await act(() => vi.advanceTimersByTimeAsync(31_000));
            expect(mocks.reviewRuns.mock.calls.length).toBeGreaterThan(before);
            expect(gone.isConnected).toBe(true);
            expect(container.querySelector("table")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("says when the list could not be read, with a way to ask again", async () => {
        mocks.reviewRuns.mockResolvedValue({ error: "Could not read the runs." });
        show({ runId: "g" });
        expect((await screen.findByRole("alert")).textContent).toBe("Could not read the runs.");
    });
});
