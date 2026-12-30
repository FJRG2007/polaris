import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ runnerJob: { findFirst: vi.fn() } }));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/github-runners", () => ({ runnerApiToken: async () => "token" }));

const { rerunFailedJobs } = await import("@/lib/runners/rerun");
const row = { id: "j", runId: "42", targetOwner: "a", targetRepo: "b" };
const fetchMock = vi.fn();

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    db.runnerJob.findFirst.mockResolvedValue(row);
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));
});

describe("rerunning failed jobs", () => {
    it("asks GitHub for the owner's own run, and records it", async () => {
        await expect(rerunFailedJobs("me", "j")).resolves.toBe("started");
        expect(db.runnerJob.findFirst.mock.calls[0]![0].where).toEqual({ id: "j", pool: { ownerId: "me" } });
        expect(fetchMock.mock.calls[0]![0]).toBe("https://api.github.com/repos/a/b/actions/runs/42/rerun-failed-jobs");
        expect(audit.recordAudit).toHaveBeenCalledOnce();
    });

    it("never builds a path from a run id that is not a number", async () => {
        db.runnerJob.findFirst.mockResolvedValue({ ...row, runId: "1/../../x" });
        await expect(rerunFailedJobs("me", "j")).resolves.toBe("unknown");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("says when GitHub refuses", async () => {
        fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
        await expect(rerunFailedJobs("me", "j")).resolves.toBe("refused");
        expect(audit.recordAudit).not.toHaveBeenCalled();
    });
});
