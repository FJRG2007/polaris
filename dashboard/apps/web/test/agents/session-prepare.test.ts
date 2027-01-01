import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-4000-8000-0000000000aa";
const REPO = "00000000-0000-4000-8000-0000000000bb";
let spare: { id: string; hostId: string | null } | null = null;
let gap: unknown = null;
let taken = 0;
const tokens: string[] = [];
const handed: { file: string; env: Record<string, string> }[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: {
            findFirst: async ({ where }: { where: { id: string; ownerId: string } }) =>
                where.id === REPO && where.ownerId === USER ? { repoFullName: "octo/Repo" } : null
        }
    }
}));
vi.mock("@/lib/agents/session-spares", () => ({
    waitingSpare: async () => spare,
    handToSpare: async (_spare: unknown, file: string, env: Record<string, string>) => {
        if (taken > 0) {
            taken -= 1;
            return false;
        }
        handed.push({ file, env });
        return true;
    }
}));
vi.mock("@/lib/agents/repository-token", () => ({
    sessionRepositoryToken: async (_userId: string, name: string) => {
        tokens.push(name);
        return "fixture-token";
    }
}));
vi.mock("@/lib/github-service", () => ({ cloneAuthHeader: (token: string) => `AUTH ${token}` }));
vi.mock("@/lib/github-app-reach", () => ({ githubInstallGapForRepo: async () => gap }));

const prepare = await import("@/lib/agents/session-prepare");
const task = { repoId: REPO, baseRef: "dev", cli: "claude" };

describe("getting the spare ready for the pick", () => {
    let next = 0;
    beforeEach(() => {
        spare = { id: `spare-${(next += 1)}`, hostId: null };
        gap = null;
        taken = 0;
        tokens.length = 0;
        handed.length = 0;
    });

    it("hands it the repository and the agent, where the session will look for them", async () => {
        expect(await prepare.prepareSpare(USER, task)).toBe(true);
        expect(handed).toHaveLength(1);
        expect(handed[0]!.file).toBe("/session/prepare.env");
        expect(handed[0]!.env).toMatchObject({
            GITHUB_REPOSITORY: "octo/Repo",
            GIT_AUTH_HEADER: "AUTH fixture-token",
            POLARIS_BASE_REF: "dev",
            POLARIS_WORKDIR: "/session/repos/octo__repo",
            POLARIS_AGENT_BINARY: "claude"
        });
    });

    it("asks for no second token while the pick is the same, and again when it changes", async () => {
        await prepare.prepareSpare(USER, task);
        expect(await prepare.prepareSpare(USER, task)).toBe(true);
        expect(tokens).toHaveLength(1);
        await prepare.prepareSpare(USER, { ...task, baseRef: "" });
        expect(handed.map(({ env }) => env.POLARIS_BASE_REF)).toEqual(["dev", ""]);
    });

    it("waits for a container still coming up", async () => {
        taken = 2;
        expect(await prepare.prepareSpare(USER, task, 1)).toBe(true);
        expect(handed).toHaveLength(1);
    });

    it("asks for no token for a repository that is not theirs or out of reach", async () => {
        expect(await prepare.prepareSpare("someone-else", task)).toBe(false);
        spare = { id: `spare-${(next += 1)}`, hostId: null };
        gap = { owner: "octo" };
        expect(await prepare.prepareSpare(USER, task)).toBe(false);
        expect(tokens).toHaveLength(0);
        expect(handed).toHaveLength(0);
    });

    it("prepares only the agent for a task with no repository", async () => {
        expect(await prepare.prepareSpare(USER, { repoId: null, baseRef: "", cli: "codex" })).toBe(
            true
        );
        expect(handed[0]!.env).toMatchObject({
            GITHUB_REPOSITORY: "",
            GIT_AUTH_HEADER: "",
            POLARIS_AGENT_BINARY: "codex"
        });
        expect(tokens).toHaveLength(0);
    });

    it("refuses a pick with a line break in it", () => {
        expect(prepare.spareTaskSchema.safeParse({ ...task, baseRef: "a\nb" }).success).toBe(false);
        expect(prepare.spareTaskSchema.safeParse(task).success).toBe(true);
    });
});
