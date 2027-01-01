// @vitest-environment jsdom
/** The run management screens, drawn from the answers their routes give. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/app/(app)/apps/runners/manage-actions", () => ({}));

const ANSWERS: Record<string, unknown> = {
    "/api/runners/all-runs": {
        data: {
            runs: [
                {
                    repo: "acme/site",
                    id: 7,
                    number: 3,
                    workflow: "CI",
                    subject: "Fix the build",
                    branch: "main",
                    sha: "abcdef0123456789",
                    pullRequest: null,
                    actor: "someone",
                    event: "push",
                    status: "completed",
                    conclusion: "success",
                    startedAt: "2026-01-01T10:00:00Z",
                    finishedAt: "2026-01-01T10:01:00Z"
                }
            ],
            next: null
        }
    },
    "/api/runners/access": { data: { locked: null } },
    "/api/runners/caches": {
        data: {
            next: null,
            usage: { size: 2048, count: 1 },
            caches: [
                {
                    id: 1,
                    key: "npm-linux",
                    ref: "refs/heads/main",
                    size: 2048,
                    createdAt: "2026-01-01T00:00:00Z",
                    usedAt: "2026-01-01T00:00:00Z"
                }
            ]
        }
    }
};
vi.mock("@/lib/poll-fetch", () => ({ readPoll: async (path: string) => ANSWERS[path] }));

const { RunList } = await import("@/app/(app)/apps/runners/run-list");
const { CachesTab } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/caches-tab");
const { Approvals } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/runs/[runId]/approvals");
const { WorkflowTools, badgeMarkdown } = await import("@/app/(app)/apps/runners/workflow-tools");

const show = (node: React.ReactElement) => render(node, { wrapper: MessagesWrapper });

afterEach(cleanup);

describe("run management", () => {
    it("lists every repository's runs and offers what to do with the chosen ones", async () => {
        show(<RunList repos={["acme/site"]} />);
        expect(await screen.findByRole("link", { name: "acme/site" })).toBeTruthy();
        fireEvent.click(screen.getByRole("checkbox", { name: "Choose run #3" }));
        expect(screen.getByRole("region", { name: "Chosen runs" })).toBeTruthy();
    });

    it("shows how much the caches hold and asks before deleting one by name", async () => {
        show(<CachesTab repo="acme/site" />);
        fireEvent.click(await screen.findByRole("button", { name: "Delete cache" }));
        expect(screen.getByText(/Delete the cache npm-linux/)).toBeTruthy();
    });

    it("says a fork's code is from outside, and will not approve it where a machine would run it", () => {
        const detail = (machinesWouldRun: boolean) =>
            ({
                run: { number: 3 },
                locked: null,
                deploymentsLocked: null,
                deployments: [],
                fork: { from: "stranger/site", machinesWouldRun }
            }) as never;
        const first = show(<Approvals repo="acme/site" runId={7} detail={detail(false)} refresh={() => {}} />);
        expect(screen.getByText(/comes from outside the repository, from stranger\/site/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Approve run" })).toHaveProperty("disabled", false);
        first.unmount();
        show(<Approvals repo="acme/site" runId={7} detail={detail(true)} refresh={() => {}} />);
        expect(screen.getByRole("button", { name: "Approve run" })).toHaveProperty("disabled", true);
    });

    it("offers a workflow's tools and builds its badge", async () => {
        const workflow = { id: 9, name: "CI", path: ".github/workflows/ci.yml", active: true, pinned: false };
        show(<WorkflowTools repo="acme/site" workflow={workflow} changed={() => {}} />);
        expect(await screen.findByRole("button", { name: "Turn off" })).toBeTruthy();
        expect(badgeMarkdown("acme/site", workflow)).toBe(
            "[![CI](https://github.com/acme/site/actions/workflows/ci.yml/badge.svg)](https://github.com/acme/site/actions/workflows/ci.yml)"
        );
    });
});
