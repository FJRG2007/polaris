import { beforeEach, describe, expect, it, vi } from "vitest";

const db = {
    agentRepo: { findFirst: vi.fn(), findUnique: vi.fn() },
    agentRun: { findFirst: vi.fn(), findMany: vi.fn() },
    codeSecurityScan: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
    codeSecurityFinding: { findMany: vi.fn() }
};
vi.mock("@polaris/db", () => ({ prisma: db }));
const dispatchRun = vi.fn();
const readAgentPause = vi.fn();
const githubRead = vi.fn();
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun }));
vi.mock("@/lib/agents/agent-pause", () => ({ readAgentPause }));
vi.mock("@/lib/code-review/pull-requests", () => ({ githubRead }));

const scan = await import("@/lib/code-review/security-scan");

const input = { repoId: "r1", ownerId: "u1", startedById: "u1" };
const SHA = "c".repeat(40);

beforeEach(() => {
    vi.clearAllMocks();
    db.agentRepo.findFirst.mockResolvedValue({ id: "r1", ownerId: "u1", repoFullName: "acme/api" });
    db.agentRun.findFirst.mockResolvedValue(null);
    db.codeSecurityFinding.findMany.mockResolvedValue([
        { id: "f1", path: "a.ts", line: 3, title: "Open\nredirect" }
    ]);
    dispatchRun.mockResolvedValue({ runId: "run1" });
});

describe("startSecurityScan", () => {
    it("dispatches a deep scan in the audit mode, listing what is known", async () => {
        expect(await scan.startSecurityScan({ ...input, scope: "deep" })).toEqual({
            runId: "run1"
        });
        const sent = dispatchRun.mock.calls[0]![0];
        expect(sent.mode).toBe("SecurityAudit");
        expect(sent.prompt).toContain("- f1 a.ts:3 Open redirect");
        expect(db.codeSecurityScan.create.mock.calls[0]![0].data).toMatchObject({
            runId: "run1",
            scope: "deep"
        });
    });

    it("starts nothing while one is going, or for another person's repository", async () => {
        db.agentRun.findFirst.mockResolvedValueOnce({ id: "x" });
        expect(await scan.startSecurityScan({ ...input, scope: "deep" })).toEqual({
            error: "running"
        });
        db.agentRepo.findFirst.mockResolvedValueOnce(null);
        expect(await scan.startSecurityScan({ ...input, scope: "deep" })).toEqual({
            error: "notFound"
        });
        expect(dispatchRun).not.toHaveBeenCalled();
    });

    it("lists the files changed since the last finished scan for a delta", async () => {
        db.codeSecurityScan.findFirst.mockResolvedValue({ headSha: "d".repeat(40) });
        githubRead
            .mockResolvedValueOnce({ default_branch: "main" })
            .mockResolvedValueOnce({ sha: SHA })
            .mockResolvedValueOnce({ files: [{ filename: "src/login.ts" }] });
        await scan.startSecurityScan({ ...input, scope: "delta" });
        expect(dispatchRun.mock.calls[0]![0].prompt).toContain("- src/login.ts");
        expect(db.codeSecurityScan.create.mock.calls[0]![0].data).toMatchObject({
            scope: "delta",
            baseSha: "d".repeat(40),
            headSha: SHA
        });
    });

    it("needs a finished scan for a delta and says when nothing changed", async () => {
        db.codeSecurityScan.findFirst.mockResolvedValueOnce(null);
        expect(await scan.startSecurityScan({ ...input, scope: "delta" })).toEqual({
            error: "noBase"
        });
        db.codeSecurityScan.findFirst.mockResolvedValueOnce({ headSha: SHA });
        githubRead
            .mockResolvedValueOnce({ default_branch: "main" })
            .mockResolvedValueOnce({ sha: SHA })
            .mockResolvedValueOnce({ files: [] });
        expect(await scan.startSecurityScan({ ...input, scope: "delta" })).toEqual({
            error: "unchanged"
        });
    });

    it("holds a scheduled scan while automatic runs are paused", async () => {
        readAgentPause.mockResolvedValue({});
        const held = await scan.startSecurityScan({ ...input, scope: "deep", scheduled: true });
        expect(held).toHaveProperty("failed");
        expect(dispatchRun).not.toHaveBeenCalled();
    });
});
