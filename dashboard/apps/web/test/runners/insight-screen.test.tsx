// @vitest-environment jsdom
/** The insight tab, drawn from what its route gives. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const figures = { workflow: "", job: "", total: 4, success: 3, failure: 1, p50: 65_000, p95: 90_000, waitP50: 2_000, waitP95: 9_000 };
const answer = vi.hoisted(() => ({ value: {} as unknown }));
vi.mock("@/lib/poll-fetch", () => ({ readPoll: async () => answer.value }));

const { InsightTab } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/insight-tab");

const show = (repo: string) => render(<InsightTab repo={repo} />, { wrapper: MessagesWrapper });
const empty = { ...figures, total: 0, success: 0, failure: 0 };

afterEach(cleanup);

describe("the insight tab", () => {
    it("shows the rate, the times and each workflow", async () => {
        answer.value = {
            data: {
                runs: figures,
                jobs: figures,
                ownMs: 120_000,
                githubMs: 0,
                days: [],
                workflows: [{ ...figures, workflow: "CI" }],
                jobList: [{ ...figures, workflow: "CI", job: "build" }],
                backfilling: true
            }
        };
        show("octo/app");
        expect(await screen.findByText("CI / build")).toBeTruthy();
        expect(screen.getAllByText("75%").length).toBeGreaterThan(0);
        expect(screen.getByText("Still reading older runs from GitHub.")).toBeTruthy();
    });

    it("says when a period has nothing", async () => {
        answer.value = {
            data: { runs: empty, jobs: empty, ownMs: 0, githubMs: 0, days: [], workflows: [], jobList: [], backfilling: false }
        };
        show("octo/empty");
        expect(await screen.findByText("No finished runs in this period.")).toBeTruthy();
    });

    it("says why GitHub did not answer", async () => {
        answer.value = { problem: "limited" };
        show("octo/limited");
        expect((await screen.findByRole("status")).textContent).toContain("request limit");
    });
});
