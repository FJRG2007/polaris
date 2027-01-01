import en from "../../messages/en-US/runners.json";
import es from "../../messages/es-ES/runners.json";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRunnerPoolSchema, runnerContainerLimits, runnerHostBusy, runnerResourcesSchema } from "@polaris/core";

const GB = 1024 ** 3;

const machine = vi.hoisted(() => ({
    probe: vi.fn(),
    prepare: vi.fn(),
    start: vi.fn(),
    isAlive: vi.fn(async () => true),
    diskBytes: vi.fn(async () => null),
    reap: vi.fn(async () => ({ log: "", facts: null })),
    sweep: vi.fn(),
    close: vi.fn(),
    reach: "engine" as const
}));
const db = vi.hoisted(() => ({
    runnerPool: { findMany: vi.fn(), update: vi.fn(async () => ({})) },
    runnerPoolTarget: { findMany: vi.fn(async () => []), update: vi.fn() },
    runnerJob: { update: vi.fn(), findMany: vi.fn(async () => []), create: vi.fn(async () => ({ id: "new" })) },
    runnerEngineJob: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) }
}));
const github = vi.hoisted(() => ({
    createRunnerJitConfig: vi.fn(),
    deleteGithubRunner: vi.fn(),
    listGithubRunners: vi.fn(async () => [{ id: 7, name: "polaris-ci-1", busy: false }])
}));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/github-runners", () => github);
vi.mock("@/lib/runners/runner-machine", () => ({
    openRunnerMachine: async () => machine,
    poolServerId: () => "local"
}));
vi.mock("@/lib/runners/callback-route", () => ({ callbackRoute: vi.fn(), NO_CALLBACK: {} }));
vi.mock("@/lib/runners/ci-repos", () => ({ renewCiLeases: async () => undefined }));
vi.mock("@/lib/runners/runner-service", () => ({ liveRunnerNames: async () => [] }));
vi.mock("@/lib/runners/runner-targets", () => ({
    syncPoolTargets: async () => ({
        targets: [{ id: "t", key: "acme/site", kind: "repo", owner: "acme", repo: "site", blocked: null, visibility: "private" }],
        dropped: [],
        note: null
    })
}));
vi.mock("@/lib/runners/runner-secrets", () => ({ secretsForTarget: async () => ({}) }));
vi.mock("@/lib/runners/runner-usage", () => ({ poolUsage: async () => [], usageFor: () => ({ minutes: 0, jobsToday: 0 }) }));
vi.mock("@/lib/runners/runner-release", () => ({ resolveRunnerRelease: vi.fn(), runnerPlatform: () => "linux-x64" }));
vi.mock("@/lib/runners/runner-demand", () => ({ describeDropped: () => null, markServed: vi.fn(), refreshDemand: vi.fn() }));
vi.mock("@/lib/runners/runner-repo-config", () => ({
    policiesForPool: async () => new Map(),
    policyFor: async () => ({}),
    refreshRepoSafety: async () => undefined,
    visibilityOf: () => "private"
}));

const { reconcileRunnerPools } = await import("@/lib/runners/runner-reconciler");
const { RUNNER_HOST_BUSY } = await import("@/lib/runners/words");

function pool(state: "idle" | "busy") {
    return {
        id: "p",
        name: "ci",
        ownerId: "o",
        hostId: null,
        error: null,
        isolation: "container",
        maxConcurrent: 2,
        perTargetConcurrent: null,
        minutesBudget: null,
        minutesWindow: "month",
        jobsPerDay: null,
        onExhausted: "pause",
        labels: "[]",
        priority: "low",
        cpuLimit: null,
        memoryLimitMb: null,
        pauseWhenBusy: true,
        busyLoadPercent: 80,
        busyFreeMemoryPercent: 15,
        jobs: [
            {
                id: "j",
                name: "polaris-ci-1",
                state,
                handle: "polaris-ci-1",
                isolation: "container",
                githubRunnerId: 7,
                targetOwner: "acme",
                targetRepo: "site",
                busyAt: new Date()
            }
        ]
    };
}

const loaded = { cpus: 8, memoryBytes: 32 * GB, diskFreeBytes: null, load1: 7.5, memoryAvailableBytes: 20 * GB };

beforeEach(() => {
    vi.clearAllMocks();
    github.listGithubRunners.mockResolvedValue([{ id: 7, name: "polaris-ci-1", busy: false }]);
    machine.probe.mockResolvedValue({ platform: "linux", arch: "x64", containerEngine: true, resources: loaded });
});

describe("a pool on a busy server", () => {
    it("starts nothing, withdraws the waiting runner and says why", async () => {
        db.runnerPool.findMany.mockResolvedValue([pool("idle")]);
        await reconcileRunnerPools();
        expect(github.createRunnerJitConfig).not.toHaveBeenCalled();
        expect(github.deleteGithubRunner).toHaveBeenCalledTimes(1);
        expect(machine.reap).toHaveBeenCalledTimes(1);
        expect(db.runnerPool.update).toHaveBeenCalledWith({ where: { id: "p" }, data: { error: RUNNER_HOST_BUSY } });
    });

    it("lets a running job finish", async () => {
        github.listGithubRunners.mockResolvedValue([{ id: 7, name: "polaris-ci-1", busy: true }]);
        db.runnerPool.findMany.mockResolvedValue([pool("busy")]);
        await reconcileRunnerPools();
        expect(machine.reap).not.toHaveBeenCalled();
        expect(github.createRunnerJitConfig).not.toHaveBeenCalled();
    });

    it("keeps a runner GitHub will not give up, since it has just taken a job", async () => {
        github.deleteGithubRunner.mockRejectedValue(new Error("busy"));
        db.runnerPool.findMany.mockResolvedValue([pool("idle")]);
        await reconcileRunnerPools();
        expect(machine.reap).not.toHaveBeenCalled();
    });
});

describe("what counts as busy", () => {
    const thresholds = { busyLoadPercent: 80, freeMemoryPercent: 15 };
    const quiet = { ...loaded, load1: 2 };

    it("reads load and free memory, and never an unmeasured one", () => {
        expect(runnerHostBusy(loaded, thresholds)).toBe(true);
        expect(runnerHostBusy(quiet, thresholds)).toBe(false);
        expect(runnerHostBusy({ ...quiet, memoryAvailableBytes: 4 * GB }, thresholds)).toBe(true);
        expect(runnerHostBusy({ cpus: 8, memoryBytes: 32 * GB, diskFreeBytes: null }, thresholds)).toBe(false);
    });

    it("waits for some room before starting again", () => {
        const close = { ...quiet, load1: 6 };
        expect(runnerHostBusy(close, thresholds)).toBe(false);
        expect(runnerHostBusy(close, thresholds, true)).toBe(true);
    });
});

describe("resource settings", () => {
    it("default to yielding, with limits from the machine", () => {
        expect(runnerResourcesSchema.parse({})).toEqual({
            priority: "low",
            cpus: null,
            memoryMb: null,
            pauseWhenBusy: true,
            busyLoadPercent: 80,
            freeMemoryPercent: 15
        });
        expect(runnerResourcesSchema.parse({ cpus: "3", memoryMb: "4096" })).toMatchObject({ cpus: 3, memoryMb: 4096 });
        expect(runnerResourcesSchema.safeParse({ memoryMb: 10 }).success).toBe(false);
        expect(runnerResourcesSchema.safeParse({ priority: "high" }).success).toBe(false);
        expect(createRunnerPoolSchema.shape.resources.parse(undefined).priority).toBe("low");
    });

    it("size a runner to leave the server room, and keep a fixed value within it", () => {
        const half = { cpus: 8, memoryBytes: 16 * GB, diskFreeBytes: null, memoryAvailableBytes: 8 * GB };
        expect(runnerContainerLimits(half, 1)).toEqual({ cpus: 4, memoryMb: 5734 });
        expect(runnerContainerLimits(half, 1, { cpus: 64, memoryMb: 999_999 })).toEqual({ cpus: 8, memoryMb: 16384 });
    });

    it("has copy for every field in both languages", () => {
        expect(Object.keys(es.resources).sort()).toEqual(Object.keys(en.resources).sort());
        expect(en.notes.hostBusy).toBe(RUNNER_HOST_BUSY);
        expect(es.notes.hostBusy).toBeTruthy();
    });
});
