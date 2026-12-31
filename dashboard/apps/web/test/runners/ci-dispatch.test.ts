/** Which member takes a queued job, and what a refusal leaves behind. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const A = "11111111-1111-4111-8111-111111111111";

const db = vi.hoisted(() => ({
    ciBackendGroup: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    ciBackend: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    runnerJob: { count: vi.fn(), create: vi.fn(), update: vi.fn(), groupBy: vi.fn(), findMany: vi.fn() },
    runnerPoolTarget: { update: vi.fn() }
}));
const github = vi.hoisted(() => ({
    createRunnerJitConfig: vi.fn(),
    deleteGithubRunner: vi.fn(),
    listGithubRunners: vi.fn()
}));
const driver = vi.hoisted(() => ({ start: vi.fn(), state: vi.fn(), cancel: vi.fn() }));
const secrets = vi.hoisted(() => ({ secretsForTarget: vi.fn() }));
const demand = vi.hoisted(() => ({ readRepoJobs: vi.fn() }));
const repos = vi.hoisted(() => ({ publishHosted: vi.fn(async () => undefined) }));
const usage = vi.hoisted(() => ({ githubMinutes: vi.fn() }));
const compute = vi.hoisted(() => ({ create: vi.fn(), destroy: vi.fn(), status: vi.fn(), list: vi.fn() }));

const tags = vi.hoisted(() => ({ circleciConfigPublished: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/github-runners", () => github);
vi.mock("@/lib/runners/runner-secrets", () => secrets);
vi.mock("@/lib/runners/runner-repo-config", () => ({
    policyFor: async () => ({ events: ["push"], secrets: [], allowPublic: false, allowForks: false }),
    visibilityOf: () => "private"
}));
vi.mock("@/lib/runners/runner-release", () => ({
    resolveRunnerRelease: async () => ({
        downloadUrl: "https://github.com/actions/runner/releases/download/v1/r.tar.gz",
        sha256: "b".repeat(64)
    })
}));
vi.mock("@/lib/runners/backends/store", () => ({
    backendKey: () => "key",
    backendMinutes: async () => new Map(),
    backendToken: async () => "token",
    driverFor: () => driver,
    monthStart: () => new Date(Date.UTC(2026, 0, 1))
}));
vi.mock("@/lib/app-extensions/registry", () => ({ appRunnerCompute: async () => compute }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));
vi.mock("@/lib/runners/backends/demand", () => demand);
vi.mock("@/lib/runners/backends/circleci-published", () => tags);
vi.mock("@/lib/runners/ci-repos", () => repos);
vi.mock("@/lib/runners/backends/github-usage", () => usage);
vi.mock("@/lib/runners/backends/sightings", () => ({ recordSighting: vi.fn() }));

const { placeGroupedJobs, settleRemoteRunners, START_DEADLINE_MS } = await import(
    "@/lib/runners/backends/dispatcher"
);
const { CiProviderError } = await import("@/lib/runners/backends/http");
const { hostedNext } = await import("@/lib/runners/backends/hosted-state");
const { recordHostedJob } = await import("@/lib/runners/backends/hosted-jobs");

const NOW = Date.UTC(2026, 0, 15);
const backend = {
    id: A,
    provider: "circleci",
    connectionId: "c",
    readyAt: new Date(NOW),
    cooldownUntil: null,
    monthlyMinutes: null,
    config: { projectSlug: "gh/a/b", repo: "a/b" }
};
const pool = { id: "pool", name: "ci", labels: '["polaris"]', maxConcurrent: 1, backendGroupId: "g" };
const target = { id: "t", key: "a/b", kind: "repo" as const, owner: "a", repo: "b", visibility: "private" };

let clock = NOW;
const own = () => ({ settle: vi.fn(async () => 0), start: vi.fn(async () => undefined) });

beforeEach(() => {
    vi.resetAllMocks();
    // Past the throttle on reading a repository's jobs.
    clock += 60_000;
    db.ciBackendGroup.findUnique.mockResolvedValue({
        id: "g",
        mode: "fallback",
        turn: 0,
        members: [{ kind: "backend", id: A }, { kind: "own" }]
    });
    db.ciBackend.findMany.mockResolvedValue([backend]);
    db.runnerJob.groupBy.mockResolvedValue([]);
    db.runnerJob.count.mockResolvedValue(0);
    db.runnerJob.create.mockResolvedValue({ id: "job" });
    secrets.secretsForTarget.mockResolvedValue({});
    demand.readRepoJobs.mockResolvedValue({ queued: 1, taken: [], starved: false });
    github.createRunnerJitConfig.mockResolvedValue({ runnerId: 5, name: "n", encodedConfig: "Sk" });
    github.deleteGithubRunner.mockResolvedValue(undefined);
    driver.start.mockResolvedValue({ externalId: "p", externalUrl: null });
    driver.cancel.mockResolvedValue(undefined);
    tags.circleciConfigPublished.mockResolvedValue(true);
    db.runnerJob.findMany.mockResolvedValue([]);
    compute.destroy.mockResolvedValue(undefined);
});

describe("placing a queued job", () => {
    it("takes the first member of the group", async () => {
        const machine = own();
        await expect(placeGroupedJobs(pool, [target], new Map(), machine, clock)).resolves.toBeNull();
        expect(driver.start).toHaveBeenCalledOnce();
        expect(machine.start).not.toHaveBeenCalled();
        expect(db.ciBackendGroup.update).toHaveBeenCalledWith({ where: { id: "g" }, data: { turn: { increment: 1 } } });
    });

    it("removes the registration, cools the refusing member and moves on", async () => {
        driver.start.mockRejectedValue(new CiProviderError("quota", 402, "out of credits"));
        const machine = own();
        await placeGroupedJobs(pool, [target], new Map(), machine, clock);
        expect(github.deleteGithubRunner).toHaveBeenCalledWith(expect.anything(), 5);
        expect(db.ciBackend.update.mock.calls[0]![0].data.lastFailure).toBe("quota");
        expect(machine.start).toHaveBeenCalledWith(target);
    });

    it("passes over CircleCI, without failing it, until this version's tag exists", async () => {
        tags.circleciConfigPublished.mockResolvedValue(false);
        const machine = own();
        await expect(placeGroupedJobs(pool, [target], new Map(), machine, clock)).resolves.toBeNull();
        expect(driver.start).not.toHaveBeenCalled();
        expect(machine.start).toHaveBeenCalledWith(target);
        expect(db.ciBackend.update).not.toHaveBeenCalled();
        expect(db.runnerJob.create).not.toHaveBeenCalled();
    });

    it("keeps a repository with pool secrets on the pool's own machine", async () => {
        secrets.secretsForTarget.mockResolvedValue({ TOKEN: "x" });
        const machine = own();
        await placeGroupedJobs(pool, [target], new Map(), machine, clock);
        expect(driver.start).not.toHaveBeenCalled();
        expect(machine.start).toHaveBeenCalledOnce();
    });

    it("says so when nobody can take the job", async () => {
        db.ciBackend.findMany.mockResolvedValue([{ ...backend, readyAt: null }]);
        db.runnerJob.count.mockImplementation(async ({ where }) => ("backendId" in where ? 1 : 0));
        await expect(placeGroupedJobs(pool, [target], new Map(), own(), clock)).resolves.toMatch(/no member/);
    });

    it("starts nothing for a job a runner is already on its way to", async () => {
        db.runnerJob.count.mockResolvedValue(1);
        await placeGroupedJobs(pool, [target], new Map(), own(), clock);
        expect(driver.start).not.toHaveBeenCalled();
    });
});

describe("following a provider runner", () => {
    const job = {
        id: "job",
        name: "polaris-ci-x",
        state: "starting",
        backendId: A,
        externalId: "p",
        githubRunnerId: 5,
        vmRegion: null,
        targetOwner: "a",
        targetRepo: "b",
        startedAt: new Date(NOW),
        busyAt: null
    };
    const offline = [{ id: 5, name: job.name, status: "offline", busy: false, labels: [] }];

    it("gives up on one that never started, so the job is placed again", async () => {
        github.listGithubRunners.mockResolvedValue(offline);
        driver.state.mockResolvedValue({ phase: "pending" });
        await settleRemoteRunners([job], new Set(["a/b"]), NOW + START_DEADLINE_MS + 1);
        expect(driver.cancel).toHaveBeenCalledOnce();
        expect(github.deleteGithubRunner).toHaveBeenCalledWith(expect.anything(), 5);
        expect(db.runnerJob.update.mock.calls[0]![0].data.state).toBe("failed");
        expect(db.ciBackend.update.mock.calls[0]![0].data.lastFailure).toBe("start");
    });

    it("counts one whose registration is gone as finished", async () => {
        github.listGithubRunners.mockResolvedValue([]);
        await settleRemoteRunners([job], new Set(["a/b"]), NOW + 1000);
        expect(db.runnerJob.update.mock.calls[0]![0].data.state).toBe("finished");
    });
});

describe("GitHub hosted as a group member", () => {
    const G = "22222222-2222-4222-8222-222222222222";
    const hosted = {
        id: G,
        provider: "github",
        connectionId: "gh",
        connection: { label: "a" },
        readyAt: new Date(NOW),
        cooldownUntil: null,
        monthlyMinutes: 100,
        config: {}
    };
    const grouped = () => {
        db.ciBackendGroup.findUnique.mockResolvedValue({
            id: "g",
            mode: "fallback",
            turn: 0,
            members: [{ kind: "backend", id: G }, { kind: "own" }]
        });
        db.ciBackend.findMany.mockResolvedValue([hosted]);
    };

    it("is published for the pick step and never booted", async () => {
        grouped();
        usage.githubMinutes.mockResolvedValue(10);
        const machine = own();
        const repo = { ...target, key: "a/hosted" };
        await placeGroupedJobs(pool, [repo], new Map(), machine, clock);
        expect(hostedNext("a/hosted")).toBe(true);
        expect(repos.publishHosted).toHaveBeenCalledWith("a/hosted");
        expect(github.createRunnerJitConfig).not.toHaveBeenCalled();
        // The job already queued for Polaris' label goes to the next member.
        expect(machine.start).toHaveBeenCalledTimes(1);
    });

    it("is passed over once the account's minutes are spent", async () => {
        grouped();
        usage.githubMinutes.mockResolvedValue(100);
        const repo = { ...target, key: "a/spent" };
        await placeGroupedJobs(pool, [repo], new Map(), own(), clock);
        expect(hostedNext("a/spent")).toBe(false);
    });

    it("cools down on a job cancelled without ever getting a machine", async () => {
        db.ciBackendGroup.findMany.mockResolvedValue([{ id: "g", members: [{ kind: "backend", id: G }] }]);
        await recordHostedJob("completed", "a/b", {
            id: 7,
            labels: ["ubuntu-latest"],
            conclusion: "cancelled",
            created_at: new Date(NOW).toISOString(),
            completed_at: new Date(NOW + 11 * 60_000).toISOString()
        });
        expect(db.ciBackend.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: [G] }, provider: "github" } })
        );
    });
});

describe("a cloud account in a group", () => {
    const cloud = {
        id: A,
        ownerId: "owner",
        provider: "cloud",
        connectionId: null,
        cloudAccountId: "acct",
        readyAt: new Date(NOW),
        cooldownUntil: null,
        monthlyMinutes: 3000,
        config: { region: "fsn1", size: "", maxVms: 2, lifetimeMinutes: 60, spendCap: 1 }
    };

    beforeEach(() => db.ciBackend.findMany.mockResolvedValue([cloud]));

    it("rents a machine that runs the job once and powers off", async () => {
        compute.create.mockResolvedValue({ id: "vm-1", priceHourly: 0.01, currency: "EUR" });
        await placeGroupedJobs(pool, [target], new Map(), own(), clock);
        const [ownerId, accountId, spec] = compute.create.mock.calls[0]!;
        expect([ownerId, accountId, spec.minimum]).toEqual(["owner", "acct", { cpus: 2, memoryGb: 4 }]);
        expect(spec.userData).toContain("shutdown -h +60");
        expect(spec.userData).toContain("ACTIONS_RUNNER_HOOK_JOB_STARTED");
        expect(db.runnerJob.update).toHaveBeenCalledWith({
            where: { id: "job" },
            data: { externalId: "vm-1", vmHourlyPrice: 0.01, vmCurrency: "EUR" }
        });
    });

    it("rents nothing past the spending cap, and moves on without cooling", async () => {
        compute.create.mockImplementation(async (_owner: string, _account: string, spec: { admit(price: number): void }) => {
            spec.admit(5);
            return { id: "never", priceHourly: 5, currency: "EUR" };
        });
        const machine = own();
        await placeGroupedJobs(pool, [target], new Map(), machine, clock);
        expect(machine.start).toHaveBeenCalledOnce();
        expect(db.ciBackend.update).not.toHaveBeenCalled();
        expect(github.deleteGithubRunner).toHaveBeenCalled();
    });

    it("passes over an account that already spent its cap", async () => {
        db.runnerJob.findMany.mockResolvedValue([
            {
                backendId: A,
                externalId: "old",
                startedAt: new Date(clock - 3_600_000),
                vmDestroyedAt: new Date(clock),
                vmHourlyPrice: 2,
                vmCurrency: "EUR"
            }
        ]);
        await placeGroupedJobs(pool, [target], new Map(), own(), clock);
        expect(compute.create).not.toHaveBeenCalled();
    });

    it("gives a cloud machine no pool secrets", async () => {
        secrets.secretsForTarget.mockResolvedValue({ TOKEN: "x" });
        await placeGroupedJobs(pool, [target], new Map(), own(), clock);
        expect(compute.create).not.toHaveBeenCalled();
    });

    it("destroys the machine once its runner has finished its job", async () => {
        github.listGithubRunners.mockResolvedValue([]);
        const job = {
            id: "job",
            name: "polaris-ci-1",
            state: "busy",
            backendId: A,
            externalId: "vm-1",
            vmRegion: "fsn1",
            githubRunnerId: 5,
            targetOwner: "a",
            targetRepo: "b",
            startedAt: new Date(clock - 60_000),
            busyAt: new Date(clock - 30_000)
        };
        await settleRemoteRunners([job], new Set(["a/b"]), clock);
        expect(compute.destroy).toHaveBeenCalledWith("acct", { id: "vm-1", region: "fsn1" });
        expect(db.runnerJob.update).toHaveBeenCalledWith({
            where: { id: "job" },
            data: { vmDestroyedAt: expect.any(Date) }
        });
    });
});
