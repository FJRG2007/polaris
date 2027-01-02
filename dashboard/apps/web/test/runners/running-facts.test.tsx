// @vitest-environment jsdom
/** A busy runner before its record is written, and a failed one's reason. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const run = { id: 7, workflow: "CI", actor: "someone", branch: "main", pullRequest: null, sha: "abcdef0123" };
vi.mock("@/lib/runners/actions-api", () => ({
    listRuns: async () => ({ data: { runs: [run], next: null } }),
    listJobs: async () => ({
        data: [
            { name: "build", status: "in_progress", runnerName: "polaris-a" },
            { name: "other", status: "in_progress", runnerName: "somebody-else" }
        ]
    })
}));
vi.mock("@/lib/poll-fetch", () => ({
    readPoll: async () => ({
        data: {
            "polaris-a": { workflow: "CI", jobName: "build", runId: "7", actor: null, ref: "main", sha: "abcdef0123" }
        }
    })
}));

const { runningFacts } = await import("@/lib/runners/running-facts");
const { JobLine } = await import("@/app/(app)/apps/runners/job-line");
const { RunnerError } = await import("@/app/(app)/apps/runners/runner-error");

afterEach(cleanup);

describe("a busy runner with no record yet", () => {
    it("is found by its name among the jobs in progress", async () => {
        await expect(runningFacts({ owner: "a", repo: "b" }, ["polaris-a"])).resolves.toEqual({
            "polaris-a": { workflow: "CI", jobName: "build", runId: "7", actor: "someone", ref: "main", sha: run.sha }
        });
    });

    it("links to its run once GitHub has answered", async () => {
        const empty = { workflow: null, jobName: null, runId: null, actor: null, ref: null, sha: null };
        render(<JobLine repo="a/b" job={{ name: "polaris-a", ...empty }} />, { wrapper: MessagesWrapper });
        const link = await screen.findByRole("link", { name: "a/b: CI / build" });
        expect(link.getAttribute("href")).toBe("/apps/runners/repos/a/b/runs/7");
    });
});

describe("a runner's error", () => {
    it("keeps a raw log line behind a toggle", () => {
        render(<RunnerError error="at Runner.Listener.Program.Main()" />, { wrapper: MessagesWrapper });
        expect(screen.getByText("The runner stopped with an error.")).toBeTruthy();
        expect(screen.getByText("at Runner.Listener.Program.Main()").closest("details")).toBeTruthy();
    });
});
