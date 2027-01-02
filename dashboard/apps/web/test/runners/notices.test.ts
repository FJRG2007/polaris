/** Who is told what about a run, and only once. */

import { NOTIFICATION_EVENTS } from "@polaris/core";
import type { HistoryRun } from "@/lib/runners/history";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    claimed: new Set<string>(),
    sent: [] as Array<{ userId: string; event: string; href: string }>,
    newer: { value: 0 },
    before: { value: "success" }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        runnerNotice: {
            createMany: async ({ data }: { data: object[] }) => {
                const key = JSON.stringify(data[0], (_, v) => (typeof v === "bigint" ? String(v) : v));
                const count = mocks.claimed.has(key) ? 0 : 1;
                mocks.claimed.add(key);
                return { count };
            }
        },
        runnerHistoryRun: {
            count: async () => mocks.newer.value,
            findFirst: async () => ({ conclusion: mocks.before.value })
        }
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: { userId: string; event: string; href: string }) => void mocks.sent.push(input)
}));
vi.mock("@/lib/connections/store", () => ({
    connectionsForUsers: async () => [{ userId: "author", label: "Octocat" }]
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));

const { onRunFinished } = await import("@/lib/runners/notices");

const repo = { full_name: "octo/app", default_branch: "main" };
const run = (over: Partial<HistoryRun> = {}): HistoryRun => ({
    id: 7,
    run_attempt: 1,
    name: "CI",
    head_branch: "main",
    head_sha: "abc",
    event: "push",
    status: "completed",
    conclusion: "failure",
    actor: { login: "octocat" },
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-01-01T10:05:00Z",
    ...over
});
const owners = ["author", "other"];
const told = () => mocks.sent.map((entry) => [entry.userId, entry.event]);

beforeEach(() => {
    mocks.claimed.clear();
    mocks.sent.length = 0;
    mocks.newer.value = 0;
    mocks.before.value = "success";
});

describe("run notices", () => {
    it("tells everybody the default branch broke, once", async () => {
        await onRunFinished(repo, run(), owners);
        await onRunFinished(repo, run(), owners);
        expect(told()).toEqual([
            ["author", "runners.failed"],
            ["other", "runners.failed"]
        ]);
        expect(mocks.sent[0]?.href).toBe("/apps/runners/repos/octo/app/runs/7");
    });

    it("says nothing more while the workflow keeps failing on the branch", async () => {
        mocks.before.value = "failure";
        await onRunFinished(repo, run({ id: 9 }), owners);
        await onRunFinished(repo, run({ id: 10, head_branch: "feature" }), owners);
        expect(told()).toEqual([]);
    });

    it("names a failure on another branch to its author, who has to ask for it", async () => {
        await onRunFinished(repo, run({ head_branch: "feature" }), owners);
        expect(told()).toEqual([["author", "runners.yourRunFailed"]]);
        const event = NOTIFICATION_EVENTS.find((entry) => entry.id === "runners.yourRunFailed");
        expect(event?.defaults).toEqual({ inapp: false, email: false });
    });

    it("says nothing of somebody else's failing branch", async () => {
        await onRunFinished(repo, run({ head_branch: "feature", actor: { login: "stranger" } }), owners);
        expect(told()).toEqual([]);
    });

    it("tells of a recovery only after a failure", async () => {
        await onRunFinished(repo, run({ conclusion: "success" }), owners);
        expect(told()).toEqual([]);
        mocks.before.value = "failure";
        await onRunFinished(repo, run({ conclusion: "success", id: 8 }), owners);
        expect(told().map(([, event]) => event)).toEqual(["runners.recovered", "runners.recovered"]);
    });

    it("says nothing once a newer run has finished on the branch", async () => {
        mocks.newer.value = 1;
        await onRunFinished(repo, run(), owners);
        expect(told()).toEqual([]);
    });

    it("asks for approval once", async () => {
        const waiting = run({ conclusion: "action_required", event: "pull_request" });
        await onRunFinished(repo, waiting, owners);
        await onRunFinished(repo, waiting, owners);
        expect(told().map(([, event]) => event)).toEqual(["runners.approval", "runners.approval"]);
    });
});
