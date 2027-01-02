/** Reading a running job's log off its runner: names, cursors, cuts and owners. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = new Map<string, Buffer>();
const calls: string[][] = [];
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        async runIn(_container: string, argv: string[]) {
            calls.push(argv);
            const [, , script = "", , first = "", second] = argv;
            if (script.includes("base64")) {
                const from = Number(second) - 1;
                return { code: 0, output: (disk.get(first) ?? Buffer.alloc(0)).subarray(from, from + 12_000).toString("base64") };
            }
            const listing = [...disk]
                .map(([name, bytes]) => `${bytes.length} ${bytes.subarray(0, 64).toString("utf8").split(/[ \n]/)[0]} ${name}\n`)
                .join("");
            return { code: 0, output: listing.slice(Number(first) - 1, Number(first) - 1 + 12_000) };
        }
    }
}));

const findFirst = vi.fn();
vi.mock("@polaris/db", () => ({ prisma: { runnerJob: { findFirst } } }));
const findServedRepo = vi.fn();
vi.mock("@/lib/runners/served-repos", () => ({ findServedRepo, canWriteActions: vi.fn() }));
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
const getJob = vi.fn();
vi.mock("@/lib/runners/actions-api", () => ({ getJob }));
vi.mock("@/lib/runners/ci-repos", () => ({ listCiRepos: vi.fn() }));
vi.mock("@/lib/runners/running-facts", () => ({ runningFacts: vi.fn() }));

const { parseBlocks, streamOf, wholeLines, readLiveChunk } = await import("@/lib/runners/live-log");
const { liveTarget } = await import("@/lib/runners/live-log-target");
const { liveQuery, readLiveLog } = await import("@/app/(app)/apps/runners/reads");

const TIMELINE = "11111111-1111-1111-1111-111111111111";
const JOB = "22222222-2222-2222-2222-222222222222";
const STEP = "33333333-3333-3333-3333-333333333333";
const name = (record: string, n = 1) => `${TIMELINE}_${record}.${n}`;
const line = (text: string) => `2026-01-01T10:00:00.0000000Z ${text}\n`;

beforeEach(() => {
    disk.clear();
    calls.length = 0;
    findFirst.mockReset();
    findServedRepo.mockReset();
    getJob.mockReset();
});

describe("the files of a runner", () => {
    it("takes only names the runner writes", () => {
        const listing = [
            `10 t ${name(JOB)}`,
            "10 t $(reboot)",
            `10 t ../${name(JOB)}`,
            `10 t ${name(JOB)};ls`,
            `x t ${name(STEP)}`
        ].join("\n");
        expect(parseBlocks(listing).map((block) => block.name)).toEqual([name(JOB)]);
    });

    it("reads the job's own record when it holds every line, and every file otherwise", () => {
        const both = parseBlocks(`90 b ${name(JOB)}\n50 a ${name(STEP)}\n40 b ${name(STEP, 2)}`);
        expect(streamOf(both).map((block) => block.name)).toEqual([name(JOB)]);
        const steps = parseBlocks(`20000 b ${name(JOB)}\n20000 a ${name(STEP)}\n20000 c ${name(TIMELINE)}`);
        expect(streamOf(steps).map((block) => block.first)).toEqual(["a", "b", "c"]);
    });

    it("holds back a line until it is whole", () => {
        expect(wholeLines(Buffer.from("one\ntw"), false)).toBe(4);
        expect(wholeLines(Buffer.from("tw"), false)).toBe(0);
        expect(wholeLines(Buffer.from("tw"), true)).toBe(2);
    });
});

describe("reading the log", () => {
    it("joins a cut line on the next read and keeps names out of the script", async () => {
        disk.set(name(JOB), Buffer.from(`\uFEFF${line("first")}2026-01-01T10:00:01.0000000Z sec`));
        const one = await readLiveChunk("join", null);
        expect(one.text).toBe(line("first"));
        disk.set(name(JOB), Buffer.from(`\uFEFF${line("first")}2026-01-01T10:00:01.0000000Z second\n`));
        const two = await readLiveChunk("join", one.next);
        expect(two.text).toBe("2026-01-01T10:00:01.0000000Z second\n");
        for (const argv of calls) expect(argv[2]).not.toContain(TIMELINE);
    });

    it("catches up over several slices without breaking a character", async () => {
        const body = line("\u00e9".repeat(100)).repeat(200);
        disk.set(name(JOB), Buffer.from(body));
        const chunk = await readLiveChunk("long", null);
        expect(chunk.text).toBe(body);
        expect(chunk.more).toBe(false);
    });

    it("asks the machine once for screens at the same place", async () => {
        disk.set(name(JOB), Buffer.from(line("x")));
        await Promise.all([readLiveChunk("shared", null), readLiveChunk("shared", null)]);
        expect(calls).toHaveLength(2);
    });
});

describe("who may read it", () => {
    it("takes a place, never a name", () => {
        const base = { repo: "acme/site", job: "5" };
        expect(liveQuery.safeParse({ ...base, file: "1", offset: "20" }).success).toBe(true);
        expect(liveQuery.safeParse(base).success).toBe(true);
        for (const bad of [{ file: "../x", offset: "0" }, { file: "0", offset: "-1" }, { file: "0" }]) {
            expect(liveQuery.safeParse({ ...base, ...bad }).success).toBe(false);
        }
    });

    it("refuses a repository none of this person's pools serve", async () => {
        findServedRepo.mockResolvedValue(null);
        expect(await readLiveLog({ repo: "acme/other", job: 5 })).toEqual({ problem: "missing" });
        expect(getJob).not.toHaveBeenCalled();
        expect(calls).toHaveLength(0);
    });

    it("looks only among this person's live contained runners", async () => {
        findFirst.mockResolvedValue(null);
        expect(await liveTarget("me", "acme", "site", "polaris-a")).toEqual({ state: "github" });
        expect(findFirst.mock.calls[0]![0].where).toMatchObject({
            name: "polaris-a",
            isolation: "container",
            pool: { ownerId: "me" }
        });
        findFirst.mockResolvedValue({ handle: "polaris-a", pool: { hostId: "h" } });
        expect(await liveTarget("me", "acme", "site", "polaris-a")).toEqual({ state: "remote" });
    });
});
