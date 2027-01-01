// @vitest-environment jsdom
/** The tests tab, drawn from what its routes give. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const answers = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/poll-fetch", () => ({ readPoll: async (path: string) => answers.value[path] }));
vi.mock("@/components/display-format", () => ({ useDisplayFormat: () => ({ dateTime: (at: string) => at }) }));

const { TestsTab } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/tests-tab");

const show = (repo: string) => render(<TestsTab repo={repo} />, { wrapper: MessagesWrapper });
const run = { runId: 7, attempt: 1, workflow: "CI", branch: "main", startedAt: "2026-01-01T10:00:00Z", status: "found" };
const broke = {
    runId: 7,
    attempt: 1,
    suite: "maths",
    name: "divides",
    outcome: "failed",
    durationMs: 2000,
    message: "expected <1>",
    ranAt: "2026-01-01T10:00:00Z"
};
const view = (over: object) => ({
    data: {
        runs: [run],
        selected: run,
        counts: { passed: 2, failed: 1, skipped: 0 },
        failures: [broke],
        slowest: [],
        flaky: [],
        scanning: 0,
        ...over
    }
});

afterEach(cleanup);

describe("the tests tab", () => {
    it("shows failures with their message, and a test's history", async () => {
        answers.value = { "/api/runners/tests": view({}), "/api/runners/test-history": { data: [broke] } };
        show("octo/app");
        fireEvent.click(await screen.findByRole("button", { name: "divides" }));
        expect(screen.getByText("expected <1>")).toBeTruthy();
        expect(await screen.findByText("History of divides")).toBeTruthy();
    });

    it("lists flaky tests with how often", async () => {
        const flaky = [{ suite: "maths", name: "wobbles", commits: 2, lastAt: "2026-01-02T10:00:00Z" }];
        answers.value = { "/api/runners/tests": view({ flaky }) };
        show("octo/flaky");
        expect(await screen.findByText("2 commits")).toBeTruthy();
        expect(screen.getByRole("button", { name: "wobbles" })).toBeTruthy();
    });

    it("says what it takes when a repository publishes no report", async () => {
        answers.value = {
            "/api/runners/tests": view({ runs: [{ ...run, status: "none" }], selected: null, failures: [] })
        };
        show("octo/none");
        expect(await screen.findByText(/JUnit XML format/)).toBeTruthy();
    });
});
