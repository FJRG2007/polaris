import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));

const { onOldRules } = await import("@/lib/runners/runner-repo-config");

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 10, minute));
const runner = (name: string, state: string, minute: number, targetRepo: string | null = "app") => ({
    name,
    state,
    startedAt: at(minute),
    targetOwner: "acme",
    targetRepo
});

describe("runners started before the rules changed", () => {
    it("names the waiting ones only, never one with a job", () => {
        const jobs = [runner("old", "idle", 1), runner("working", "busy", 1), runner("new", "idle", 9)];
        expect(onOldRules(jobs, [{ key: "acme/app", updatedAt: at(5) }]).map((job) => job.name)).toEqual(["old"]);
    });

    it("leaves other repositories and ones with no rules of their own", () => {
        const jobs = [runner("other", "idle", 1, "site"), runner("whole", "idle", 1, null)];
        expect(onOldRules(jobs, [{ key: "acme/app", updatedAt: at(5) }])).toEqual([]);
        expect(onOldRules(jobs, [{ key: "acme", updatedAt: at(5) }]).map((job) => job.name)).toEqual(["whole"]);
    });

    it("names the waiting ones an earlier Polaris started, rules or not", () => {
        const jobs = [runner("old", "idle", 1), runner("working", "busy", 1), runner("new", "idle", 9)];
        expect(onOldRules(jobs, [], at(5)).map((job) => job.name)).toEqual(["old"]);
        expect(onOldRules(jobs, [], null)).toEqual([]);
    });
});
