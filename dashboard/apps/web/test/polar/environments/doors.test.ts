/**
 * The other doors to environments: the MCP tools refuse every change from a
 * session's own token (an agent may not widen its own sandbox) and answer
 * secrets by name only; a session started from another runs in that one's
 * environment and may name no other; the start form takes an id, "none" or
 * nothing; the new permission exists and is labeled; and every key the
 * screens build at run time is in both catalogs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as core from "@polaris/core";
import * as schema from "@/lib/agents/environments/schema";

const calls: string[] = [];
const parent = { environmentId: null as string | null };

vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/session", () => ({ userHasManage: async () => false }));
vi.mock("@/lib/agents/session-queue", () => ({ admitSession: vi.fn() }));
vi.mock("@/lib/agents/session-runtime", () => ({ deliverFirstPrompt: vi.fn() }));
vi.mock("@/lib/agents/environments/store", async (original) => ({
    ...(await original<typeof import("@/lib/agents/environments/store")>()),
    listEnvironments: async () => [
        {
            id: "e1",
            name: "Backend",
            description: "",
            scope: "personal",
            networkAccess: "none",
            allowedHosts: [],
            allowPackageManagers: true,
            allowMcpServers: true,
            variables: "",
            secretNames: ["API_TOKEN"],
            networkSecrets: [{ name: "Stripe", host: "api.stripe.com", header: "Authorization", prefix: "Bearer" }],
            setupScript: "",
            repositories: [],
            isDefault: false,
            canEdit: true,
            updatedAt: ""
        }
    ],
    createEnvironment: async () => {
        calls.push("create");
        return { problem: "forbidden" };
    },
    updateEnvironment: async () => {
        calls.push("update");
        return { problem: "notFound" };
    },
    environmentForStart: async (_user: string, want: { explicit: string | null }) =>
        want.explicit === "missing" ? { problem: "notFound" } : { id: want.explicit ?? "resolved-default" }
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findFirst: async () => ({ environmentId: parent.environmentId })
        }
    }
}));

const { ENVIRONMENT_TOOLS } = await import("@/lib/mcp/tools/environments");
const { startEnvironment } = await import("@/lib/agents/session-api");

const tool = (name: string) => ENVIRONMENT_TOOLS.find((entry) => entry.name === name)!;
const caller = (over: Record<string, unknown> = {}) =>
    ({ userId: "u1", isAdmin: false, scopes: ["agents.read", "agents.manage"], keyId: "k1", ...over }) as never;

beforeEach(() => {
    calls.length = 0;
    parent.environmentId = null;
});

describe("the MCP tools", () => {
    it("refuse every change from a session's own token", async () => {
        const fromSession = caller({ keyId: null, sessionId: "s1" });
        await expect(tool("agent_environment_create").run({ name: "x" } as never, fromSession)).rejects.toThrow(/may not change environments/);
        await expect(
            tool("agent_environment_update").run({ environmentId: "e1", environment: { name: "x" } } as never, fromSession)
        ).rejects.toThrow(/may not change environments/);
        expect(calls).toEqual([]);
    });

    it("pass the store's refusal on in a sentence", async () => {
        await expect(tool("agent_environment_create").run({ name: "x" } as never, caller())).rejects.toThrow(/organization's environments/);
    });

    it("list secrets by name only, and need the right scopes", async () => {
        const answer = await tool("agent_environments_list").run({} as never, caller());
        expect(JSON.stringify(answer)).toContain("API_TOKEN");
        expect(tool("agent_environments_list").scope).toBe("agents.read");
        expect(tool("agent_environment_create").scope).toBe("agents.manage");
        expect(ENVIRONMENT_TOOLS.every((entry) => entry.category === "development")).toBe(true);
    });
});

describe("a session started by a key or a tool", () => {
    const local = { place: "local" as const };

    it("takes the one named, none, or whichever applies", async () => {
        expect(await startEnvironment({ userId: "u1" }, local, "Backend", "")).toBe("Backend");
        expect(await startEnvironment({ userId: "u1" }, local, "none", "")).toBeNull();
        expect(await startEnvironment({ userId: "u1" }, local, "", "acme/app")).toBe("resolved-default");
        await expect(startEnvironment({ userId: "u1" }, local, "missing", "")).rejects.toThrow(/No environment called missing/);
        await expect(startEnvironment({ userId: "u1" }, { place: "host" }, "Backend", "")).rejects.toThrow(/own containers/);
        expect(await startEnvironment({ userId: "u1" }, { place: "host" }, "", "")).toBeNull();
    });

    it("from inside a session runs in that session's environment, and names no other", async () => {
        parent.environmentId = "sealed-env";
        expect(await startEnvironment({ userId: "u1", sessionId: "s1" }, local, "", "")).toBe("sealed-env");
        await expect(startEnvironment({ userId: "u1", sessionId: "s1" }, local, "none", "")).rejects.toThrow(/that one's environment/);
        await expect(startEnvironment({ userId: "u1", sessionId: "s1" }, local, "Open", "")).rejects.toThrow(/that one's environment/);
    });
});

describe("the start form", () => {
    const base = { title: "t", cli: "claude" };

    it("takes an environment id, none, or nothing", () => {
        expect(core.startAgentSessionSchema.parse(base).environmentId).toBeNull();
        expect(core.startAgentSessionSchema.parse({ ...base, environmentId: "none" }).environmentId).toBe("none");
        const id = "00000000-0000-4000-8000-0000000000e1";
        expect(core.startAgentSessionSchema.parse({ ...base, environmentId: id }).environmentId).toBe(id);
        expect(core.startAgentSessionSchema.safeParse({ ...base, environmentId: "../etc" }).success).toBe(false);
    });
});

describe("the permission", () => {
    it("exists, carries what it needs, and is labeled in both locales", () => {
        expect(core.PERMISSIONS).toContain("agents.environments");
        expect(core.impliedBy("agents.environments")).toEqual(expect.arrayContaining(["agents.manage", "agents.read"]));
        for (const locale of ["en-US", "es-ES"]) {
            const admin = JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/admin.json`), "utf8"));
            expect(admin.roles.permissions.agents.environments).toBeTruthy();
            const mcp = JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/mcp.json`), "utf8"));
            expect(JSON.stringify(mcp)).toContain("agents_environments");
        }
    });

    it("is read where the organization's environments are changed", () => {
        const actor = readFileSync(resolve(__dirname, "../../../src/lib/agents/environments/actor.ts"), "utf8");
        const service = readFileSync(resolve(__dirname, "../../../src/lib/agents/environments/service.ts"), "utf8");
        expect(actor).toMatch(/userHasManage\(user, "agents\.environments"\)/);
        expect(service).toMatch(/scopes\.includes\("agents\.environments"\)/);
        // The doors the MCP tools and the API load never pull in the session machinery.
        expect(service).not.toMatch(/@\/lib\/session/);
    });
});

describe("the words built at run time", () => {
    const catalogs = ["en-US", "es-ES"].map((locale) => ({
        locale,
        polar: JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/polar.json`), "utf8")).environments,
        agents: JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/agents.json`), "utf8")).environments
    }));

    it("are in both catalogs", () => {
        const problems: schema.IssueProblem[] = [
            "required", "tooLong", "tooMany", "control", "hostShape", "hostWildcard", "hostAddress",
            "hostInternal", "duplicate", "nameShape", "reserved", "line", "unclosed", "repoShape"
        ];
        for (const { locale, polar, agents } of catalogs) {
            for (const problem of problems) expect(polar.issue[problem], `${locale} issue.${problem}`).toBeTruthy();
            for (const level of schema.NETWORK_ACCESS) {
                expect(polar.network[level].name, `${locale} ${level}`).toBeTruthy();
                expect(polar.network[level].hint, `${locale} ${level}`).toBeTruthy();
            }
            for (const scope of schema.ENVIRONMENT_SCOPES) expect(polar.scope[scope]).toBeTruthy();
            for (const refusal of ["noAccess", "viewingAs", "rateLimited", "issues", "inUse", "notFound", "forbidden", "tooMany", "nameTaken", "secretsUnreadable", "notContainer"])
                expect(polar.errors[refusal], `${locale} errors.${refusal}`).toBeTruthy();
            for (const code of ["invalid", "forbidden", "rateLimited", "notFound", "notContainer"])
                expect(polar.session.errors[code], `${locale} session.errors.${code}`).toBeTruthy();
            expect(agents.errors.notYours).toBeTruthy();
            expect(agents.errors.containerOnly).toBeTruthy();
        }
    });
});
