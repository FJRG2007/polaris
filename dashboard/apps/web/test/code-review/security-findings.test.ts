import { beforeEach, describe, expect, it, vi } from "vitest";
import * as runtime from "../../../../packages/agent-runtime/utils/securityFindings";

const db = {
    codeSecurityScan: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    codeSecurityFinding: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn()
    },
    codeSecurityFindingEvent: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    agentRun: { findUnique: vi.fn() }
};
vi.mock("@polaris/db", () => ({ prisma: db }));
const authenticateRun = vi.fn();
vi.mock("@/lib/agents/agent-auth", () => ({ authenticateRun }));

const schema = await import("@/lib/code-review/security-findings-schema");
const lib = await import("@/lib/code-review/security-findings");
const route = await import("@/app/api/agents/security-findings/route");

const REPO = "0198a000-0000-7000-8000-000000000001";
const ID = "0198a000-0000-7000-8000-000000000002";

const finding = (over: Record<string, unknown> = {}) => ({
    title: "Anyone can read another account's file",
    explanation: "The id is not checked against the session.",
    category: "access-control",
    severity: "high",
    reachability: "external",
    exploitability: "easy",
    cwe: 639,
    path: "src/files.ts",
    line: 12,
    quote_hash: "a".repeat(64),
    blast_radius: { consumers: ["src/download.ts"] },
    fix_prompt: "Check the owner.",
    verification: { verdict: "confirmed", evidence: "No check in the middleware either." },
    ...over
});

const report = (over: Record<string, unknown> = {}) =>
    schema.reportSchema.parse({
        risk: { level: "high", reason: "Reaches the file store." },
        findings: [finding()],
        ...over
    });

const caller = { runId: "run1", repoId: REPO };

beforeEach(() => {
    vi.clearAllMocks();
    db.codeSecurityScan.findUnique.mockResolvedValue({
        id: "scan1",
        scope: "deep",
        prNumber: null,
        headSha: null
    });
    db.codeSecurityFinding.findUnique.mockResolvedValue(null);
    db.codeSecurityFinding.create.mockResolvedValue({ id: "f1" });
    db.codeSecurityFindingEvent.findMany.mockResolvedValue([]);
});

describe("the report schema", () => {
    it("names the same values the run's tool offers", () => {
        expect(schema.SEVERITIES).toEqual(runtime.SECURITY_SEVERITIES);
        expect(schema.CATEGORIES).toEqual(runtime.SECURITY_CATEGORIES);
        expect(schema.REACHABILITY).toEqual(runtime.REACHABILITY);
        expect(schema.EXPLOITABILITY).toEqual(runtime.EXPLOITABILITY);
        expect(schema.RISK_LEVELS).toEqual(runtime.SECURITY_RISK_LEVELS);
        expect(schema.EXPOSURES).toEqual(runtime.SURFACE_EXPOSURES);
    });

    it("refuses an unverified finding and a path outside the repository", () => {
        for (const bad of [
            finding({ verification: undefined }),
            finding({ path: "../etc/passwd" }),
            finding({ path: "/etc/passwd" }),
            finding({ severity: "nit" })
        ])
            expect(schema.findingSchema.safeParse(bad).success).toBe(false);
    });
});

describe("recordSecurityReport", () => {
    it("stores a new finding with its history and the scan's risk", async () => {
        const done = await lib.recordSecurityReport(caller, report({ complete: true }));
        expect(done).toEqual({ recorded: 1, resolved: 0 });
        expect(db.codeSecurityFinding.create.mock.calls[0]![0].data).toMatchObject({
            repoId: REPO,
            severity: "high",
            severityRank: 3,
            prNumber: null
        });
        expect(db.codeSecurityFindingEvent.create.mock.calls[0]![0].data.kind).toBe("found");
        expect(db.codeSecurityScan.update.mock.calls[0]![0].data).toMatchObject({
            riskLevel: "high",
            completedAt: expect.any(Date)
        });
    });

    it("caps a finding nobody can reach at low", async () => {
        await lib.recordSecurityReport(
            caller,
            report({ findings: [finding({ severity: "critical", reachability: "none" })] })
        );
        expect(db.codeSecurityFinding.create.mock.calls[0]![0].data.severity).toBe("low");
    });

    it("keeps a dismissal and reopens a fixed finding", async () => {
        db.codeSecurityFinding.findUnique.mockResolvedValueOnce({ id: "f1", status: "dismissed" });
        await lib.recordSecurityReport(caller, report());
        expect(db.codeSecurityFinding.update.mock.calls[0]![0].data.status).toBeUndefined();

        db.codeSecurityFinding.findUnique.mockResolvedValueOnce({ id: "f1", status: "fixed" });
        await lib.recordSecurityReport(caller, report());
        expect(db.codeSecurityFinding.update.mock.calls[1]![0].data.status).toBe("open");
    });

    it("marks resolved findings fixed only within the run's repository", async () => {
        db.codeSecurityFinding.updateMany.mockResolvedValue({ count: 1 });
        const done = await lib.recordSecurityReport(
            caller,
            report({ findings: [], resolved: [{ id: ID, evidence: "The route is gone." }] })
        );
        expect(done?.resolved).toBe(1);
        expect(db.codeSecurityFinding.updateMany.mock.calls[0]![0].where).toEqual({
            id: ID,
            repoId: REPO,
            status: "open"
        });
    });

    it("makes a pull request scan from the run, and records nothing for a plain run", async () => {
        db.codeSecurityScan.findUnique.mockResolvedValue(null);
        db.agentRun.findUnique.mockResolvedValueOnce({ prNumber: 7, headSha: "b".repeat(40) });
        db.codeSecurityScan.create.mockResolvedValue({
            id: "scan2",
            scope: "pull",
            prNumber: 7,
            headSha: null
        });
        await lib.recordSecurityReport(caller, report());
        expect(db.codeSecurityFinding.create.mock.calls[0]![0].data.prNumber).toBe(7);

        db.agentRun.findUnique.mockResolvedValueOnce({ prNumber: null, headSha: null });
        expect(await lib.recordSecurityReport(caller, report())).toBeNull();
    });

    it("masks credentials in the run's text and leaves code alone", () => {
        expect(lib.clean(`const apiKey = "abcdefgh12345678";`)).toBe(
            `const apiKey = "[redacted]";`
        );
        expect(lib.clean("see /workspace/src/a.ts")).toBe("see src/a.ts");
        expect(lib.clean("const authToken = request.headers.token;")).toBe(
            "const authToken = request.headers.token;"
        );
    });
});

describe("listFindings", () => {
    const filters = {
        repoId: null,
        severity: null,
        category: null,
        reachability: null,
        status: "open" as const,
        cursor: null
    };

    it("pages by severity then id, within the caller's repositories", async () => {
        const rows = Array.from({ length: lib.FINDINGS_PAGE_SIZE + 1 }, (_, index) => ({
            id: `id${index}`,
            repoId: REPO,
            severityRank: 3,
            lastSeenAt: new Date(0),
            repo: { repoFullName: "acme/api" }
        }));
        db.codeSecurityFinding.findMany.mockResolvedValue(rows);
        const page = await lib.listFindings([REPO], filters);
        expect(page.rows).toHaveLength(lib.FINDINGS_PAGE_SIZE);
        expect(page.next).toBe(`3:id${lib.FINDINGS_PAGE_SIZE - 1}`);

        await lib.listFindings([REPO], { ...filters, cursor: `3:${ID}`, severity: "high" });
        expect(db.codeSecurityFinding.findMany.mock.calls[1]![0].where).toMatchObject({
            repoId: { in: [REPO] },
            severity: "high",
            OR: [{ severityRank: { lt: 3 } }, { severityRank: 3, id: { lt: ID } }]
        });
    });

    it("reads nothing for a repository that is not the caller's", async () => {
        const page = await lib.listFindings([REPO], { ...filters, repoId: ID });
        expect(page.rows).toEqual([]);
        expect(db.codeSecurityFinding.findMany).not.toHaveBeenCalled();
    });
});

describe("securityRiskLine", () => {
    it("says the level, a plain reason and the open count", async () => {
        db.codeSecurityScan.findFirst.mockResolvedValue({
            riskLevel: "moderate",
            riskReason: "Touches @octocat <b>login</b> see https://x.test/a"
        });
        db.codeSecurityFinding.count.mockResolvedValue(2);
        expect(await lib.securityRiskLine(REPO, 7)).toBe(
            "**Security risk: Moderate.** Touches octocat blogin/b see. 2 open security findings."
        );
        db.codeSecurityScan.findFirst.mockResolvedValue(null);
        expect(await lib.securityRiskLine(REPO, 7)).toBeNull();
    });
});

describe("POST /api/agents/security-findings", () => {
    const post = (body: unknown) =>
        route.POST(
            new Request("http://localhost/api/agents/security-findings", {
                method: "POST",
                body: JSON.stringify(body)
            })
        );
    const valid = { risk: { level: "low", reason: "Docs only." }, findings: [] };

    it("refuses a caller that is not a run, and a malformed report", async () => {
        authenticateRun.mockResolvedValueOnce(null);
        expect((await post(valid)).status).toBe(401);
        authenticateRun.mockResolvedValueOnce(caller);
        expect((await post({ findings: "no" })).status).toBe(400);
        expect(db.codeSecurityScan.update).not.toHaveBeenCalled();
    });

    it("records under the run's own repository", async () => {
        authenticateRun.mockResolvedValue(caller);
        const answer = await post({ ...valid, findings: [finding()], repoId: ID });
        expect(answer.status).toBe(200);
        expect(db.codeSecurityFinding.create.mock.calls[0]![0].data.repoId).toBe(REPO);
    });
});
