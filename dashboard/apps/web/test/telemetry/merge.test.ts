/** Merging issues and taking one out again: the counts have to come back. */

import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { table: string; op: string; args: any }[]);
const answers = vi.hoisted(() => ({}) as Record<string, (args: any) => unknown>);

vi.mock("@polaris/db", () => {
    const table = (name: string) =>
        new Proxy(
            {},
            {
                get: (_target, op: string) => async (args: any) => {
                    calls.push({ table: name, op, args });
                    return answers[`${name}.${op}`]?.(args) ?? (op === "findMany" ? [] : {});
                }
            }
        );
    const tx: unknown = new Proxy(
        {},
        { get: (_target, name: string) => (name === "$executeRaw" ? async () => 0 : table(name)) }
    );
    return { prisma: { $transaction: async (work: (client: unknown) => unknown) => work(tx) } };
});

const { mergeIssues, unmergeIssue } = await import("@/lib/telemetry/merge-service");

const day = new Date("2026-09-04T00:00:00.000Z");
const issue = (id: string, timesSeen: number) => ({
    id,
    fingerprint: `f-${id}`,
    type: "Error",
    title: id,
    culprit: "",
    level: "error",
    timesSeen,
    firstSeen: day,
    lastSeen: day
});
const sent = (table: string, op: string) => calls.filter((c) => c.table === table && c.op === op).map((c) => c.args);

describe("merging", () => {
    it("folds into the most seen issue and remembers each fingerprint", async () => {
        calls.length = 0;
        answers["telemetryIssue.findMany"] = () => [issue("big", 10), issue("small", 3)];
        answers["telemetryIssueUser.count"] = () => 2;
        expect(await mergeIssues("p", ["small", "big"], "u")).toBe("big");
        expect(sent("telemetryIssueAlias", "upsert")[0].create).toMatchObject({
            fingerprint: "f-small",
            issueId: "big",
            timesSeen: 3
        });
        expect(sent("telemetryEvent", "updateMany")[0]).toMatchObject({ data: { fingerprint: "f-small" } });
        expect(sent("telemetryIssue", "delete")).toEqual([{ where: { id: "small" } }]);
        expect(sent("telemetryIssue", "update")[0].data.timesSeen).toEqual({ increment: 3 });
    });

    it("does nothing with fewer than two issues still there", async () => {
        answers["telemetryIssue.findMany"] = () => [issue("big", 10)];
        expect(await mergeIssues("p", ["big", "gone"], "u")).toBeNull();
    });
});

describe("unmerging", () => {
    it("gives the fingerprint its own issue with its events and counts", async () => {
        calls.length = 0;
        answers["telemetryIssueAlias.findUnique"] = () => ({ ...issue("x", 3), issueId: "big" });
        answers["telemetryIssue.create"] = () => ({ id: "split" });
        answers["telemetryEvent.findMany"] = () => [
            { id: "1", at: new Date("2026-09-04T10:00:00.000Z"), userHash: "a" },
            { id: "2", at: new Date("2026-09-04T11:00:00.000Z"), userHash: "a" }
        ];
        expect(await unmergeIssue("p", "big", "f-x", "u")).toBe("split");
        expect(sent("telemetryDay", "create")[0].data).toMatchObject({ issueId: "split", day, count: 2 });
        const updates = sent("telemetryIssue", "update");
        expect(updates[0].data).toMatchObject({ userCount: 1 });
        expect(updates[1]).toMatchObject({ where: { id: "big" }, data: { timesSeen: { decrement: 3 } } });
    });

    it("refuses a fingerprint merged into another issue", async () => {
        answers["telemetryIssueAlias.findUnique"] = () => ({ ...issue("x", 3), issueId: "other" });
        expect(await unmergeIssue("p", "big", "f-x", "u")).toBeNull();
    });
});
