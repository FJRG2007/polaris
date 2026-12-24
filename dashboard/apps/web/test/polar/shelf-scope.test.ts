/**
 * Polar's projects, skills, agents and code-review repositories follow the
 * open workspace: another organization's row is hidden and refused, a row
 * saved before workspaces (no organization) stays on the personal shelf, and a
 * new row is stamped with the open one.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string; ownerId: string; orgId: string | null };
type Where = Record<string, unknown>;

const state = vi.hoisted(() => ({
    tables: {} as Record<string, Row[]>,
    next: 0
}));

function matches(row: Row, where: Where | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, value]) => {
        if (key === "OR") return (value as Where[]).some((arm) => matches(row, arm));
        if (key === "ownerId_repoFullName") {
            const pair = value as { ownerId: string; repoFullName: string };
            return row.ownerId === pair.ownerId && row.repoFullName === pair.repoFullName;
        }
        if (value && typeof value === "object" && "in" in value) return (value as { in: unknown[] }).in.includes(row[key]);
        return (row[key] ?? null) === value;
    });
}

function table(name: string) {
    const rows = () => (state.tables[name] ??= []);
    return {
        findMany: vi.fn(async ({ where }: { where?: Where } = {}) => rows().filter((row) => matches(row, where))),
        findFirst: vi.fn(async ({ where }: { where?: Where }) => rows().find((row) => matches(row, where)) ?? null),
        findUnique: vi.fn(async ({ where }: { where?: Where }) => rows().find((row) => matches(row, where)) ?? null),
        count: vi.fn(async ({ where }: { where?: Where }) => rows().filter((row) => matches(row, where)).length),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = { id: `row-${++state.next}`, orgId: null, ...data } as Row;
            rows().push(row);
            return row;
        }),
        updateMany: vi.fn(async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
            const hit = rows().filter((row) => matches(row, where));
            for (const row of hit) Object.assign(row, data);
            return { count: hit.length };
        }),
        deleteMany: vi.fn(async ({ where }: { where: Where }) => {
            const before = rows().length;
            state.tables[name] = rows().filter((row) => !matches(row, where));
            return { count: before - state.tables[name]!.length };
        }),
        upsert: vi.fn(
            async ({ where, create, update }: { where: Where; create: Record<string, unknown>; update: Record<string, unknown> }) => {
                const found = rows().find((row) => matches(row, where));
                if (found) return Object.assign(found, update);
                const row = { id: `row-${++state.next}`, orgId: null, ...create } as Row;
                rows().push(row);
                return row;
            }
        )
    };
}

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        polarProject: table("polarProject"),
        polarSkill: table("polarSkill"),
        polarAgent: table("polarAgent"),
        agentRepo: table("agentRepo")
    }
}));
vi.mock("@polaris/config", () => ({ getCapabilities: () => ({}) }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/runners/runner-labels", () => ({ parseLabels: () => [] }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({ inheritedConfig: async () => ({}) }));

import * as projects from "@/lib/polar/projects";
import * as skills from "@/lib/polar/skills/store";
import * as agents from "@/lib/polar/agents/store";
import * as repos from "@/lib/agents/agent-repo-service";

const OWNER = "user-1";
const PERSONAL = { orgId: null };
const ORG_A = { orgId: "org-a" };
const ORG_B = { orgId: "org-b" };

const IDS = {
    legacy: "00000000-0000-4000-8000-000000000001",
    inA: "00000000-0000-4000-8000-000000000002",
    inB: "00000000-0000-4000-8000-000000000003",
    shared: "00000000-0000-4000-8000-000000000004"
};

function agentRow(id: string, orgId: string | null, extra: Partial<Row> = {}): Row {
    return {
        id,
        ownerId: OWNER,
        orgId,
        name: `agent-${id.slice(-1)}`,
        description: "",
        instructions: "",
        skills: [],
        connectorIds: [],
        web: false,
        choice: null,
        engine: "polar",
        account: null,
        models: [],
        modelPolicy: "preferred",
        permission: null,
        mode: "all",
        shared: false,
        ...extra
    };
}

beforeEach(() => {
    state.tables = {};
    state.next = 0;
});

describe("Polar projects", () => {
    beforeEach(() => {
        state.tables.polarProject = [
            { id: IDS.legacy, ownerId: OWNER, orgId: null, name: "old", instructions: "" },
            { id: IDS.inA, ownerId: OWNER, orgId: "org-a", name: "a", instructions: "" }
        ];
    });

    it("refuses another workspace's project and keeps a legacy one personal", async () => {
        expect(await projects.updatePolarProject(OWNER, IDS.inA, { name: "x" }, ORG_B)).toBe(false);
        expect(await projects.deletePolarProject(OWNER, IDS.inA, ORG_B)).toBe(false);
        expect(await projects.updatePolarProject(OWNER, IDS.legacy, { name: "x" }, ORG_A)).toBe(false);
        expect(await projects.updatePolarProject(OWNER, IDS.legacy, { name: "renamed" }, PERSONAL)).toBe(true);
        expect(await projects.deletePolarProject(OWNER, IDS.inA, ORG_A)).toBe(true);
    });

    it("stamps a new project with the open workspace, and refuses with none", async () => {
        const made = await projects.createPolarProject(OWNER, { name: "new", instructions: "" }, ORG_B);
        expect(made).not.toBeNull();
        expect(state.tables.polarProject!.find((row) => row.id === made!.id)?.orgId).toBe("org-b");
        expect(await projects.createPolarProject(OWNER, { name: "none", instructions: "" }, null)).toBeNull();
    });
});

describe("Polar skills", () => {
    beforeEach(() => {
        state.tables.polarSkill = [
            { id: IDS.legacy, ownerId: OWNER, orgId: null, name: "old", description: "d", instructions: "i", enabled: true },
            { id: IDS.inA, ownerId: OWNER, orgId: "org-a", name: "in-a", description: "d", instructions: "i", enabled: true }
        ];
    });

    it("lists only the open workspace's skills, legacy ones on the personal shelf", async () => {
        expect((await skills.listSkills(OWNER, ORG_A)).map((skill) => skill.id)).toEqual([IDS.inA]);
        expect((await skills.listSkills(OWNER, PERSONAL)).map((skill) => skill.id)).toEqual([IDS.legacy]);
        expect((await skills.enabledSkills(OWNER, ORG_B)).length).toBe(0);
        expect(await skills.listSkills(OWNER, null)).toEqual([]);
    });

    it("refuses changes to another workspace's skill and stamps new ones", async () => {
        expect(await skills.deleteSkill(OWNER, IDS.inA, ORG_B)).toBe(false);
        const made = await skills.createSkill(OWNER, { name: "fresh", description: "d", instructions: "i" }, "custom", ORG_B);
        expect(typeof made).toBe("object");
        expect(state.tables.polarSkill!.at(-1)?.orgId).toBe("org-b");
        expect(await skills.createSkill(OWNER, { name: "nope", description: "d", instructions: "i" }, "custom", null)).toBe(
            "not_found"
        );
    });
});

describe("Polar agents", () => {
    beforeEach(() => {
        state.tables.polarAgent = [
            agentRow(IDS.legacy, null),
            agentRow(IDS.inA, "org-a"),
            agentRow(IDS.inB, "org-b"),
            agentRow(IDS.shared, "org-b", { ownerId: "admin", shared: true })
        ];
    });

    it("offers the open workspace's agents plus the instance-wide ones", async () => {
        const inA = (await agents.listAgents(OWNER, ORG_A)).map((agent) => agent.id).sort();
        expect(inA).toEqual([IDS.inA, IDS.shared].sort());
        const personal = (await agents.listAgents(OWNER, PERSONAL)).map((agent) => agent.id).sort();
        expect(personal).toEqual([IDS.legacy, IDS.shared].sort());
    });

    it("refuses another workspace's agent by id", async () => {
        expect(await agents.agentFor(OWNER, IDS.inB, ORG_A)).toBeNull();
        expect((await agents.agentFor(OWNER, IDS.legacy, PERSONAL))?.id).toBe(IDS.legacy);
        expect(await agents.deleteAgent(OWNER, IDS.inB, ORG_A)).toBe(false);
    });
});

describe("Code-review repositories", () => {
    const config = {
        execution: "polaris",
        poolId: null,
        model: null,
        effort: null,
        push: "never",
        shell: "off",
        enabled: true,
        pullRequests: true,
        issues: false,
        gate: false,
        review: null,
        learnings: null
    } as unknown as Parameters<typeof repos.upsertAgentRepo>[1]["config"];

    it("stamps a new repository and refuses re-saving it from another workspace", async () => {
        const input = { repoFullName: "acme/app", installationId: "acme", isPrivate: false, config };
        const made = await repos.upsertAgentRepo(OWNER, input, ORG_A);
        expect(made?.created).toBe(true);
        expect(state.tables.agentRepo![0]!.orgId).toBe("org-a");
        expect(await repos.upsertAgentRepo(OWNER, input, ORG_B)).toBeNull();
        expect(await repos.upsertAgentRepo(OWNER, input, null)).toBeNull();
        expect((await repos.upsertAgentRepo(OWNER, input, ORG_A))?.created).toBe(false);
    });

    it("keeps an unscoped caller (a session picking a repository) working", async () => {
        state.tables.agentRepo = [{ id: "repo-old", ownerId: OWNER, orgId: null, repoFullName: "acme/old" }];
        const input = { repoFullName: "acme/old", installationId: "acme", isPrivate: false, config };
        expect(await repos.upsertAgentRepo(OWNER, input)).toEqual({ id: "repo-old", created: false });
    });
});
