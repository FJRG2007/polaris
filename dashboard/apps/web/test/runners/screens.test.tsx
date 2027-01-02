// @vitest-environment jsdom
/** Each repository screen, drawn from the answers its routes give. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/app/(app)/apps/runners/run-actions", () => ({ runAction: vi.fn(async () => ({})) }));
vi.mock("@/app/(app)/apps/runners/manage-actions", () => ({}));
vi.mock("@/app/(app)/apps/runners/repos/actions", () => ({
    setRepoPolicyAction: vi.fn(async () => ({})),
    setForkApprovalAction: vi.fn(async () => ({}))
}));

const run = {
    id: 7,
    number: 3,
    attempt: 1,
    workflow: "CI",
    path: ".github/workflows/ci.yml",
    subject: "Fix the build",
    branch: "main",
    sha: "abcdef0123456789",
    pullRequest: 12,
    actor: "someone",
    event: "push",
    status: "in_progress",
    conclusion: null,
    startedAt: "2026-01-01T10:00:00Z",
    finishedAt: null
};
const job = {
    id: 1,
    name: "build",
    status: "in_progress",
    conclusion: null,
    startedAt: "2026-01-01T10:00:00Z",
    completedAt: null,
    runnerName: "polaris-a",
    steps: [
        { number: 1, name: "Check out", status: "completed", conclusion: "success", startedAt: null, completedAt: null }
    ]
};
const ANSWERS: Record<string, unknown> = {
    "/api/runners/job-log/live": { data: { state: "github" } },
    "/api/runners/runs": { data: { runs: [run], next: null } },
    "/api/runners/workflows": {
        data: [{ id: 9, name: "CI", path: ".github/workflows/ci.yml", active: true }]
    },
    "/api/runners/workflow-graph": {
        data: { nodes: [{ key: "build", label: "build", jobIds: [] }], edges: [] }
    },
    "/api/runners/access": { data: { locked: "permission" } },
    "/api/runners/annotations": { data: [] },
    "/api/runners/artifacts": { data: [] },
    "/api/runners/run": {
        data: {
            run,
            jobs: [job, { ...job, id: 2, name: "test", status: "queued", steps: [] }],
            graph: {
                nodes: [
                    { key: "build", label: "build", jobIds: [1] },
                    { key: "test", label: "test", jobIds: [2] }
                ],
                edges: [{ from: "build", to: "test" }]
            },
            locked: "permission",
            latestAttempt: 1,
            waitingFor: null,
            fork: null,
            deployments: [],
            deploymentsLocked: "permission"
        }
    }
};
vi.mock("@/lib/poll-fetch", () => ({ readPoll: async (path: string) => ANSWERS[path] }));

const { RunList } = await import("@/app/(app)/apps/runners/run-list");
const { WorkflowsTab } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/workflows-tab");
const { RunView } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/runs/[runId]/run-view");
const { RepoPolicyCard } = await import("@/app/(app)/apps/runners/repos/repos-view");

const show = (screenToShow: React.ReactElement) => render(screenToShow, { wrapper: MessagesWrapper });

afterEach(cleanup);

describe("opening a run", () => {
    it("has its title at once when a list showed it, with thin lines only where the jobs go", async () => {
        const first = show(<RunList repo="acme/web" />);
        await screen.findByText("Fix the build");
        first.unmount();

        const { container } = show(<RunView repo="acme/web" runId={7} />);
        // Before anything is answered.
        expect(screen.getByText("Fix the build")).toBeTruthy();
        const blocks = [...container.querySelectorAll(".animate-pulse")];
        expect(blocks.length).toBeGreaterThan(0);
        expect(blocks.every((block) => /\bh-3\b|\bsize-4\b/.test(block.className))).toBe(true);
        expect((await screen.findAllByText("build")).length).toBeGreaterThan(0);
    });
});

describe("the repository screens", () => {
    it("lists runs with their commit, pull request and a way into each", async () => {
        show(<RunList repo="acme/site" />);
        const link = await screen.findByRole("link", { name: "Fix the build" });
        expect(link.getAttribute("href")).toBe("/apps/runners/repos/acme/site/runs/7");
        expect(screen.getByRole("link", { name: "#12" })).toBeTruthy();
        expect(screen.getByRole("link", { name: "abcdef0" })).toBeTruthy();
    });

    it("draws a workflow's jobs", async () => {
        show(<WorkflowsTab repo="acme/site" />);
        expect((await screen.findAllByText("build")).length).toBeGreaterThan(0);
    });

    it("shows a live run: graph edges, steps, why the log waits and why buttons are off", async () => {
        const { container } = show(<RunView repo="acme/site" runId={7} />);
        expect(await screen.findByText("Check out")).toBeTruthy();
        expect(container.querySelector('[data-edge="build>test"]')).toBeTruthy();
        expect(screen.getByText(/only when the job ends/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Cancel run" })).toHaveProperty("disabled", true);
        expect(screen.getByText(/lacks Actions/)).toBeTruthy();
    });

    it("offers a save only once the policy differs", () => {
        show(
            <RepoPolicyCard
                poolIds={["p1", "p2"]}
                heading="one, two"
                repo={{
                    key: "acme/site",
                    kind: "repo",
                    owner: "acme",
                    repo: "site",
                    policy: { events: ["push"], allowForks: false, allowPublic: false, secrets: false },
                    visibility: "private",
                    forkApproval: null,
                    refusal: null,
                    warning: null,
                    perRepo: true
                }}
            />
        );
        expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
        fireEvent.click(screen.getAllByRole("checkbox")[1]!);
        expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    });
});
