/**
 * Runs and jobs of the engine: started once however many dashboards try, read
 * back after a restart, ended when their container is lost, and never started
 * for a commit a stranger wrote.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const world = vi.hoisted(() => ({
    runs: [] as any[],
    jobs: [] as any[],
    started: [] as string[],
    written: [] as Array<{ name: string; path: string; content: string }>,
    state: "running" as string,
    log: "",
    removed: [] as string[],
    next: 0
}));

vi.mock("@polaris/db", () => {
    const runOf = (row: Row) => world.runs.find((run) => run.id === row.runId);
    const matches = (row: Row, where: Row = {}): boolean =>
        Object.entries(where).every(([key, want]) => {
            if (key === "NOT") return !matches(row, want);
            if (key === "run") return matches(runOf(row)!, want);
            const have = row[key] ?? null;
            if (want && typeof want === "object") {
                if ("in" in want) return want.in.includes(have);
                if ("not" in want) return have !== want.not;
                return true;
            }
            return have === want;
        });
    const apply = (row: Row, data: Row) => {
        for (const [key, value] of Object.entries(data)) {
            if (value === undefined) continue;
            row[key] = value && typeof value === "object" && "increment" in value ? (row[key] ?? 0) + value.increment : value;
        }
    };
    const withRun = (row: Row) => ({ ...row, run: runOf(row) });
    const table = (rows: () => Row[]) => ({
        findMany: async ({ where }: Row = {}) => rows().filter((row) => matches(row, where)).map(withRun),
        findUnique: async ({ where }: Row) => rows().find((row) => matches(row, where)) ?? null,
        findUniqueOrThrow: async ({ where }: Row) => rows().find((row) => matches(row, where))!,
        count: async ({ where }: Row = {}) => rows().filter((row) => matches(row, where)).length,
        update: async ({ where, data }: Row) => apply(rows().find((row) => matches(row, where))!, data),
        updateMany: async ({ where, data }: Row) => {
            const found = rows().filter((row) => matches(row, where));
            for (const row of found) apply(row, data);
            return { count: found.length };
        }
    });
    const runs = {
        ...table(() => world.runs),
        findMany: async ({ where }: Row = {}) =>
            world.runs
                .filter((run) => matches(run, where))
                .map((run) => ({ ...run, jobs: world.jobs.filter((job) => job.runId === run.id).map((j) => ({ ...j })) })),
        deleteMany: async () => ({ count: 0 })
    };
    const jobs = {
        ...table(() => world.jobs),
        createMany: async ({ data }: { data: Row[] }) => {
            for (const row of data) {
                const taken = world.jobs.some(
                    (job) => job.runId === row.runId && job.jobId === row.jobId && job.index === row.index
                );
                if (!taken) world.jobs.push({ id: `00000000-0000-4000-8000-${String(++world.next).padStart(12, "0")}`, state: "queued", attempts: 0, allowFailure: false, timeoutMinutes: 360, ...row });
            }
            return { count: data.length };
        }
    };
    // The real lock is Postgres's; one transaction at a time here too.
    let turn: Promise<unknown> = Promise.resolve();
    const prisma = {
        runnerEngineRun: runs,
        runnerEngineJob: jobs,
        runnerJob: { count: async () => 0 },
        runnerCiState: { findMany: async () => [] },
        runnerPool: { findUnique: async () => ({ ownerId: "owner" }) },
        $executeRaw: async () => 0,
        $transaction: (work: (db: unknown) => Promise<unknown>) => {
            const result = turn.then(() => work(prisma));
            turn = result.catch(() => undefined);
            return result;
        }
    };
    return { prisma };
});

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k", POLARIS_DATA_DIR: "/nowhere" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({ ciphertext: Buffer.from(value), nonce: Buffer.from("n"), keyId: "1" }),
    decryptSecret: ({ ciphertext }: { ciphertext: Buffer }) => ciphertext.toString()
}));
vi.mock("@/lib/runners/ci-repos", () => ({ github: async () => Response.json({}, { status: 503 }) }));
vi.mock("@/lib/runners/runner-demand", () => ({ markServed: async () => undefined }));
vi.mock("@/lib/runners/resources", () => ({
    storedResources: () => ({ priority: "low", cpus: null, memoryMb: null, pauseWhenBusy: false })
}));
vi.mock("@/lib/github-runners", () => ({ runnerApiToken: async () => "api" }));
vi.mock("@/lib/github-service", () => ({
    GitHubStatusError: class extends Error {},
    githubAppInstallationToken: async () => "fake-job-token"
}));
vi.mock("@/lib/runners/engine/code-store", () => ({ keepCommit: async () => "" }));
vi.mock("@/lib/runners/engine/plan-events", () => ({ planEvents: async () => undefined }));
vi.mock("@/lib/runners/engine/action-store", () => ({
    ActionError: class extends Error {},
    collectActions: async () => [],
    pruneActions: async () => undefined
}));
vi.mock("@/lib/runners/engine/serving", () => ({
    EngineRefusal: class extends Error {},
    ENGINE_LIVE: ["starting", "running"],
    servingPools: async () => [
        { id: "pool", ownerId: "owner", hostId: null, maxConcurrent: 4, perTargetConcurrent: null, labels: "[]", targets: [{ id: "t", blocked: null }] }
    ],
    poolLabels: () => ["polaris"],
    allowedBy: async () => ({}),
    heldSecrets: async () => ({ TOKEN: "fake-secret-value" })
}));
vi.mock("@/lib/runners/runner-machine", () => ({
    poolServerId: () => "local",
    openRunnerMachine: async () => ({
        prepare: async () => undefined,
        probe: async () => ({ resources: { cpus: 4, memoryBytes: 8e9 } }),
        startJob: async ({ name }: { name: string }) => void world.started.push(name),
        writeJobFile: async (name: string, path: string, content: Buffer) =>
            void world.written.push({ name, path, content: content.toString("utf8") }),
        jobState: async () => world.state,
        jobLog: async () => world.log,
        stopJob: async () => undefined,
        removeJob: async (name: string) => void world.removed.push(name),
        diskBytes: async () => 0,
        close: () => undefined
    })
}));

const { runEngine } = await import("@/lib/runners/engine/pass");
const { startJobs, watchJobs } = await import("@/lib/runners/engine/execute");

const NOW = 1_800_000_000_000;
const WORKFLOW = `
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [20, 22]
    outputs:
      made: \${{ steps.s.outputs.made }}
    steps:
      - id: s
        run: echo made=\${{ matrix.node }} >> "$GITHUB_OUTPUT"
  ship:
    needs: build
    runs-on: self-hosted
    steps:
      - run: echo \${{ needs.build.outputs.made }} \${{ secrets.TOKEN }}
`;

const run = (over: Row = {}) => ({
    id: "10000000-0000-4000-8000-000000000001",
    repoKey: "acme/site",
    workflow: ".github/workflows/ci.yml",
    source: WORKFLOW,
    event: "push",
    number: 1,
    state: "queued",
    concurrencyGroup: null,
    cancelRequestedAt: null,
    createdAt: new Date(NOW),
    context: {
        event: "push",
        ref: "refs/heads/main",
        sha: "a".repeat(40),
        baseRef: null,
        number: null,
        action: null,
        facts: { repository: { default_branch: "main" }, vars: {} }
    },
    ...over
});

const result = (conclusion: string, outputs: Record<string, string> = {}) =>
    `::polaris-result::${JSON.stringify({ result: conclusion, exitCode: 100, reported: true, outputs, truncated: false })}`;

beforeEach(() => {
    Object.assign(world, { runs: [run()], jobs: [], started: [], written: [], removed: [], state: "running", log: "", next: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});

const states = () => world.jobs.map((job) => `${job.jobId}:${job.index}:${job.state}:${job.result ?? ""}`);

describe("a run", () => {
    it("runs the matrix, then what needs it, with the outputs passed on", async () => {
        await runEngine(NOW);
        expect(states()).toEqual(["build:0:running:", "build:1:running:"]);
        const sent = world.written.filter((file) => file.path.endsWith(".polaris-job.json"));
        expect(sent).toHaveLength(2);
        // The job is written before the file that starts it.
        expect(world.written.findIndex((f) => f.path.endsWith("-go"))).toBeGreaterThan(
            world.written.findIndex((f) => f.path.endsWith(".polaris-job.json"))
        );

        world.state = "exited";
        world.log = `x fake-secret-value\n${result("succeeded", { made: "22" })}`;
        await runEngine(NOW + 30_000);
        expect(world.jobs[0].log).toBe("x ***");
        expect(world.jobs[0].tokenValue).toBeNull();
        expect(states().at(-1)).toBe("ship:0:running:");

        world.log = result("succeeded");
        await runEngine(NOW + 60_000);
        await runEngine(NOW + 90_000);
        expect(world.runs[0]).toMatchObject({ state: "done", result: "success" });
    });

    it("skips what needs a failed job and fails", async () => {
        await runEngine(NOW);
        world.state = "exited";
        world.log = result("failed");
        await runEngine(NOW + 30_000);
        await runEngine(NOW + 60_000);
        expect(states()).toContain("ship:0:done:skipped");
        expect(world.runs[0]).toMatchObject({ state: "done", result: "failure" });
    });

    it("is started once by two dashboards at the same time", async () => {
        world.runs = [run({ state: "running" })];
        const { advanceRun, activeRuns } = await import("@/lib/runners/engine/advance");
        await advanceRun((await activeRuns())[0]!);
        await Promise.all([startJobs(NOW), startJobs(NOW)]);
        expect(world.started).toHaveLength(2);
        expect(new Set(world.started).size).toBe(2);
        expect(world.jobs.map((job) => job.attempts)).toEqual([1, 1]);
    });

    it("does not start a commit a stranger could have written", async () => {
        const theirs = {
            head: { repo: { full_name: "other/site" } },
            base: { repo: { full_name: "acme/site" } },
            author_association: "NONE",
            user: { type: "User" }
        };
        const pr = run({
            event: "pull_request",
            context: { ...run().context, event: "pull_request", number: 3, facts: { pull_request: theirs, vars: {} } }
        });
        world.runs = [pr];
        await runEngine(NOW);
        expect(world.started).toEqual([]);
        expect(states()).toEqual(["build:0:done:failure", "build:1:done:failure"]);
    });
});

describe("a job left behind", () => {
    const live = (over: Row = {}) => ({
        id: "00000000-0000-4000-8000-000000000099",
        runId: run().id,
        jobId: "build",
        index: 0,
        state: "running",
        container: "polaris-engine-a",
        poolId: "pool",
        hostId: null,
        attempts: 1,
        timeoutMinutes: 360,
        startedAt: new Date(NOW),
        claimedAt: new Date(NOW),
        ...over
    });

    it("is read back by a dashboard that did not start it", async () => {
        world.jobs = [live()];
        await watchJobs(NOW + 1000);
        expect(world.jobs[0].state).toBe("running");
        world.state = "exited";
        world.log = result("succeeded", { made: "1" });
        await watchJobs(NOW + 2000);
        expect(world.jobs[0]).toMatchObject({ state: "done", result: "success", outputs: { made: "1" } });
        expect(world.removed).toEqual(["polaris-engine-a"]);
    });

    it("fails when its container is gone", async () => {
        world.jobs = [live()];
        world.state = "gone";
        await watchJobs(NOW + 1000);
        expect(world.jobs[0]).toMatchObject({ state: "done", result: "failure" });
    });

    it("is left alone while its machine does not answer", async () => {
        world.jobs = [live()];
        world.state = "unknown";
        await watchJobs(NOW + 24 * 60 * 60 * 1000);
        expect(world.jobs[0].state).toBe("running");
        expect(world.removed).toEqual([]);
    });

    it("waits again when its start was cut short, and gives up after three", async () => {
        world.jobs = [live({ state: "starting", startedAt: null })];
        await watchJobs(NOW + 60_000);
        expect(world.jobs[0].state).toBe("starting");
        await watchJobs(NOW + 16 * 60_000);
        expect(world.jobs[0]).toMatchObject({ state: "queued", container: null });

        world.jobs = [live({ state: "starting", startedAt: null, attempts: 3 })];
        await watchJobs(NOW + 16 * 60_000);
        expect(world.jobs[0]).toMatchObject({ state: "done", result: "failure" });
    });
});
