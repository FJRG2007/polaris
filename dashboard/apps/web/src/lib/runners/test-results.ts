/**
 * The test results of a repository's runs, read from their artifacts when
 * somebody looks and kept so a test's past can be shown.
 *
 * GitHub lists a run's artifacts for all its attempts together, so each is
 * given to the attempt that was running when it was uploaded.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { TEST_DAYS } from "./history";
import { readFlaky, type Flaky } from "./flaky";
import { github, type CiRepo } from "./ci-repos";
import { readReports, TooLarge, type TestCase } from "./junit";

type Repo = Pick<CiRepo, "owner" | "repo">;

const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
const MAX_ARTIFACTS = 5;
const REPORT_NAME = /test|junit|xunit|surefire|report|result/i;
const RECENT_RUNS = 30;
/** Runs read in the background on one visit. */
const SCAN_BATCH = 10;

const artifactsSchema = z.object({
    artifacts: z.array(
        z.object({
            id: z.number().int().positive(),
            name: z.string(),
            size_in_bytes: z.number(),
            expired: z.boolean(),
            created_at: z.string()
        })
    )
});

type Artifact = z.infer<typeof artifactsSchema>["artifacts"][number];
type Status = "found" | "none" | "tooLarge";

const keyOf = (repo: Repo) => `${repo.owner}/${repo.repo}`;

async function download(repo: Repo, id: number): Promise<Uint8Array> {
    const res = await github(repo, `/actions/artifacts/${id}/zip`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_ARTIFACT_BYTES) {
            await reader.cancel();
            throw new TooLarge("the artifact is past the limit");
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

async function readAttempt(repo: Repo, artifacts: readonly Artifact[]): Promise<{ status: Status; cases: TestCase[] }> {
    const cases: TestCase[] = [];
    let large = false;
    for (const artifact of artifacts.slice(0, MAX_ARTIFACTS)) {
        try {
            if (artifact.size_in_bytes > MAX_ARTIFACT_BYTES) throw new TooLarge("the artifact is past the limit");
            await readReports(await download(repo, artifact.id), cases);
        } catch (error) {
            if (!(error instanceof TooLarge)) throw error;
            large = true;
        }
    }
    return { status: cases.length ? "found" : large ? "tooLarge" : "none", cases };
}

const reading = new Map<string, Promise<void>>();
/** Runs that could not be read, and when: not asked for again for a while. */
const failedAt = new Map<string, number>();
const RETRY_AFTER_MS = 10 * 60 * 1000;

/** Read and keep the reports of every attempt of a run not yet read. Two askers
 *  of one run share the read, so its cases are never written twice. */
export function scanRun(repo: Repo, runId: number): Promise<void> {
    const key = `${keyOf(repo)}:${runId}`;
    let pending = reading.get(key);
    if (!pending) {
        pending = scanAttempts(repo, runId)
            .catch((error: unknown) => {
                if (failedAt.size > 1_000) failedAt.clear();
                failedAt.set(key, Date.now());
                console.error("polaris: a run's test reports could not be read:", error);
            })
            .finally(() => reading.delete(key));
        reading.set(key, pending);
    }
    return pending;
}

async function scanAttempts(repo: Repo, runId: number): Promise<void> {
    const repoKey = keyOf(repo);
    const id = BigInt(runId);
    const [attempts, scanned] = await Promise.all([
        prisma.runnerHistoryRun.findMany({
            where: { repoKey, runId: id },
            orderBy: { attempt: "asc" },
            select: { attempt: true, sha: true, startedAt: true }
        }),
        prisma.runnerTestScan.findMany({ where: { repoKey, runId: id }, select: { attempt: true } })
    ]);
    const done = new Set(scanned.map((row) => row.attempt));
    if (attempts.every((entry) => done.has(entry.attempt))) return;

    const res = await github(repo, `/actions/runs/${runId}/artifacts?per_page=100`);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const reports = artifactsSchema
        .parse(await res.json())
        .artifacts.filter((entry) => !entry.expired && REPORT_NAME.test(entry.name));

    for (const [index, attempt] of attempts.entries()) {
        if (done.has(attempt.attempt)) continue;
        // A first attempt nobody recorded keeps its uploads to itself.
        const from = attempt.attempt === 1 ? 0 : attempt.startedAt.getTime();
        const until = attempts[index + 1]?.startedAt.getTime() ?? Number.POSITIVE_INFINITY;
        const own = reports.filter((entry) => {
            const at = Date.parse(entry.created_at);
            return at >= from && at < until;
        });
        const { status, cases } = await readAttempt(repo, own);
        const run = { repoKey, runId: id, attempt: attempt.attempt };
        await prisma.$transaction([
            prisma.runnerTestCase.deleteMany({ where: run }),
            prisma.runnerTestCase.createMany({
                data: cases.map((entry) => ({ ...run, ...entry, sha: attempt.sha, ranAt: attempt.startedAt }))
            }),
            prisma.runnerTestScan.createMany({
                data: [{ ...run, status, ranAt: attempt.startedAt }],
                skipDuplicates: true
            })
        ]);
    }
}

const scanning = new Map<string, number>();

/** Read a batch of recent runs in the background. Answers how many are left. */
function scanInBackground(repo: Repo, runIds: readonly number[]): number {
    const repoKey = keyOf(repo);
    const busy = scanning.get(repoKey);
    if (busy !== undefined) return busy;
    const batch = runIds.slice(0, SCAN_BATCH);
    if (batch.length === 0) return 0;
    scanning.set(repoKey, batch.length);
    void (async () => {
        for (const runId of batch) {
            await scanRun(repo, runId);
            scanning.set(repoKey, (scanning.get(repoKey) ?? 1) - 1);
        }
    })().finally(() => scanning.delete(repoKey));
    return batch.length;
}

export interface TestRun {
    runId: number;
    attempt: number;
    workflow: string;
    branch: string;
    startedAt: string;
    /** Null until its artifacts have been looked at. */
    status: Status | null;
}

export interface CaseView {
    runId: number;
    attempt: number;
    suite: string;
    name: string;
    outcome: string;
    durationMs: number;
    message: string | null;
    ranAt: string;
}

export interface TestsView {
    runs: TestRun[];
    selected: TestRun | null;
    counts: { passed: number; failed: number; skipped: number };
    failures: CaseView[];
    slowest: CaseView[];
    flaky: Flaky[];
    /** Runs still being read in the background. */
    scanning: number;
}

const view = (row: {
    runId: bigint;
    attempt: number;
    suite: string;
    name: string;
    outcome: string;
    durationMs: number;
    message: string | null;
    ranAt: Date;
}): CaseView => ({
    runId: Number(row.runId),
    attempt: row.attempt,
    suite: row.suite,
    name: row.name,
    outcome: row.outcome,
    durationMs: row.durationMs,
    message: row.message,
    ranAt: row.ranAt.toISOString()
});

export async function readTests(repo: Repo, asked?: number): Promise<TestsView> {
    const repoKey = keyOf(repo);
    // A run picked by hand is read now; the rest are read behind the page.
    if (asked) await scanRun(repo, asked);
    const history = await prisma.runnerHistoryRun.findMany({
        where: { repoKey, startedAt: { gte: new Date(Date.now() - TEST_DAYS * 86_400_000) } },
        orderBy: { startedAt: "desc" },
        take: RECENT_RUNS,
        select: { runId: true, attempt: true, workflow: true, branch: true, startedAt: true }
    });
    const scans = await prisma.runnerTestScan.findMany({
        where: { repoKey, runId: { in: history.map((row) => row.runId) } },
        select: { runId: true, attempt: true, status: true }
    });
    const statuses = new Map(scans.map((row) => [`${row.runId}:${row.attempt}`, row.status as Status]));
    const runs: TestRun[] = history.map((row) => ({
        runId: Number(row.runId),
        attempt: row.attempt,
        workflow: row.workflow,
        branch: row.branch,
        startedAt: row.startedAt.toISOString(),
        status: statuses.get(`${row.runId}:${row.attempt}`) ?? null
    }));
    const unread = [...new Set(runs.filter((run) => run.status === null).map((run) => run.runId))].filter(
        (runId) => Date.now() - (failedAt.get(`${repoKey}:${runId}`) ?? 0) > RETRY_AFTER_MS
    );
    const left = scanInBackground(repo, unread);

    const selected = runs.find((run) => (asked ? run.runId === asked : run.status === "found")) ?? null;
    const none = {
        runs,
        selected,
        flaky: await readFlaky(repoKey),
        counts: { passed: 0, failed: 0, skipped: 0 },
        failures: [],
        slowest: []
    };
    if (!selected) return { ...none, scanning: left };
    const where = { repoKey, runId: BigInt(selected.runId), attempt: selected.attempt };
    const [counts, failures, slowest] = await Promise.all([
        prisma.runnerTestCase.groupBy({ by: ["outcome"], where, _count: { _all: true } }),
        prisma.runnerTestCase.findMany({
            where: { ...where, outcome: "failed" },
            orderBy: [{ suite: "asc" }, { name: "asc" }],
            take: 100
        }),
        prisma.runnerTestCase.findMany({ where, orderBy: { durationMs: "desc" }, take: 20 })
    ]);
    const count = (outcome: string) => counts.find((row) => row.outcome === outcome)?._count._all ?? 0;
    return {
        ...none,
        counts: { passed: count("passed"), failed: count("failed"), skipped: count("skipped") },
        failures: failures.map(view),
        slowest: slowest.map(view),
        scanning: left
    };
}

/** One test's last results, newest first. */
export async function readTestHistory(repo: Repo, suite: string, name: string): Promise<CaseView[]> {
    const rows = await prisma.runnerTestCase.findMany({
        where: { repoKey: keyOf(repo), suite, name },
        orderBy: { ranAt: "desc" },
        take: 50
    });
    return rows.map(view);
}
