/**
 * What GitHub is asked for when a run gets its token, through the two doors that
 * hand one out: the route the runtime calls and the container a server run boots.
 */

import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn(),
    composeUp: vi.fn(),
    repo: vi.fn(),
    review: vi.fn(),
    state: vi.fn(),
    secret: vi.fn()
}));

vi.mock("@polaris/db", () => ({ prisma: { agentRepo: { findUnique: mocks.repo } } }));
vi.mock("@/lib/integration-service", () => ({
    getIntegrationState: mocks.state,
    getIntegrationSecret: mocks.secret,
    upsertIntegration: vi.fn()
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.test" }));
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        composeUp = mocks.composeUp;
    }
}));
vi.mock("@/lib/agents/agent-auth", () => ({ authenticateRun: mocks.authenticate }));
vi.mock("@/lib/agents/agent-run-service", () => ({ markRunStarted: vi.fn() }));
vi.mock("@/lib/agents/review-gate", () => ({ reviewSettingsFor: mocks.review }));
vi.mock("@/lib/agents/leftover-containers", () => ({ reapLeftoverContainers: async () => 0 }));

import { startServerRun } from "@/lib/agents/agent-server-executor";
import { POST } from "@/app/api/agents/github/installation-token/route";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const READ_ONLY_RUN = {
    contents: "read",
    issues: "write",
    pull_requests: "write",
    actions: "read",
    checks: "write"
};
const RUN = { ...READ_ONLY_RUN, contents: "write", workflows: "write" };
const GRANTED = { ...RUN, administration: "write" };

interface Asked {
    repositories: string[];
    permissions: Record<string, string>;
}
let asked: Asked[] = [];
let unreachable: string[] = [];
let failure: number | null = null;

function repository(
    push = "restricted",
    linkedRepos: string[] = [],
    permissions: object = GRANTED
): void {
    mocks.repo.mockResolvedValue({
        repoFullName: "acme/site",
        ownerId: "owner-1",
        push,
        review: null
    });
    mocks.review.mockResolvedValue({ linkedRepos });
    mocks.state.mockResolvedValue({
        hasSecret: true,
        config: {
            method: "app",
            appId: "1",
            installations: [{ id: 7, login: "acme", permissions }]
        }
    });
}

function ask(body?: unknown, query = ""): Promise<Response> {
    return POST(
        new Request(`https://polaris.example.test/api/agents/github/installation-token${query}`, {
            method: "POST",
            ...(body === undefined
                ? {}
                : { body: typeof body === "string" ? body : JSON.stringify(body) })
        })
    );
}

async function start(): Promise<Record<string, string>> {
    await startServerRun({
        runId: "run-1",
        runToken: "run-token",
        repoId: "repo-1",
        repoFullName: "acme/site",
        prompt: "Review this"
    });
    return mocks.composeUp.mock.calls[0]![0].services[0].env;
}

beforeEach(() => {
    vi.clearAllMocks();
    asked = [];
    unreachable = [];
    failure = null;
    repository();
    mocks.authenticate.mockResolvedValue({
        runId: "run-1",
        repoId: "repo-1",
        repoFullName: "acme/site"
    });
    mocks.secret.mockResolvedValue(JSON.stringify({ pem: PEM }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        expect(url).toBe("https://api.github.com/app/installations/7/access_tokens");
        const body = JSON.parse(String(init.body)) as Asked;
        asked.push(body);
        if (failure) return new Response("{}", { status: failure });
        if (body.repositories.some((name) => unreachable.includes(name)))
            return new Response("{}", { status: 422 });
        return Response.json({ token: `token-${body.repositories.join("+")}` });
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the token route", () => {
    it("asks for the run's repository and permissions only", async () => {
        expect((await ask()).status).toBe(200);
        expect(asked).toEqual([{ repositories: ["site"], permissions: RUN }]);
    });

    it("asks for no more than the installation was granted", async () => {
        repository("restricted", [], { contents: "write", issues: "read" });
        await ask();
        expect(asked[0]!.permissions).toEqual({ contents: "write", issues: "read" });
    });

    it("narrows to the permissions asked for and never widens past a run's", async () => {
        await ask({ permissions: { contents: "read", actions: "write", administration: "write" } });
        expect(asked[0]!.permissions).toEqual({ contents: "read", actions: "read" });
    });

    it("mints nothing that can push on a read-only repository", async () => {
        repository("disabled");
        await ask({ permissions: { contents: "write", workflows: "write" } });
        await ask();
        expect(asked.map((one) => one.permissions)).toEqual([{ contents: "read" }, READ_ONLY_RUN]);
    });

    it("refuses a body it cannot read and a request for nothing a run holds", async () => {
        expect((await ask("{")).status).toBe(400);
        expect((await ask({ permissions: { contents: "admin" } })).status).toBe(400);
        expect((await ask({ permissions: { administration: "write" } })).status).toBe(403);
        expect((await ask({ permissions: {} })).status).toBe(403);
        expect(asked).toEqual([]);
    });

    it("reaches the linked repositories asked for, read only", async () => {
        repository("restricted", ["shared", "acme/design"]);
        const response = await ask(
            { permissions: { contents: "read" } },
            "?repos=site,shared,secret,site"
        );
        expect(await response.json()).toEqual({ token: "token-site+shared" });
        expect(asked).toEqual([
            { repositories: ["site", "shared"], permissions: { contents: "read" } }
        ]);
    });

    it("never reaches a linked repository with a write token", async () => {
        repository("restricted", ["shared"]);
        await ask({ permissions: { contents: "write" } }, "?repos=site,shared");
        expect(asked).toEqual([{ repositories: ["site"], permissions: { contents: "write" } }]);
    });

    it("leaves out a linked repository the installation does not reach", async () => {
        repository("restricted", ["shared", "gone"]);
        unreachable = ["gone"];
        const response = await ask(
            { permissions: { contents: "read" } },
            "?repos=site,shared,gone"
        );
        expect(await response.json()).toEqual({ token: "token-site+shared" });
    });

    it("says which refusal is an administrator's to fix and which to retry", async () => {
        unreachable = ["site"];
        const missing = await ask();
        expect(missing.status).toBe(403);
        expect((await missing.json()).error).toContain("does not reach acme/site");

        failure = 502;
        const away = await ask();
        expect(away.status).toBe(503);
        expect((await away.json()).error).toContain("Try again in a moment");
    });
});

describe("a server run's container", () => {
    it("gets a token for its own repository and no linked one", async () => {
        const env = await start();
        expect(asked).toEqual([{ repositories: ["site"], permissions: RUN }]);
        expect(env.GH_TOKEN).toBe("token-site");
        expect(env).not.toHaveProperty("POLARIS_LINKED_READ_TOKEN");
    });

    it("cannot push from a read-only repository", async () => {
        repository("disabled");
        await start();
        expect(asked[0]!.permissions).toEqual(READ_ONLY_RUN);
    });

    it("reads its linked repositories with a token of their own", async () => {
        repository("restricted", ["shared"]);
        const env = await start();
        expect(env.GH_TOKEN).toBe("token-site");
        expect(env.POLARIS_LINKED_READ_TOKEN).toBe("token-site+shared");
        expect(asked[1]).toEqual({
            repositories: ["site", "shared"],
            permissions: { contents: "read" }
        });
    });

    it("says the App does not reach the repository instead of a bare status", async () => {
        unreachable = ["site"];
        await expect(start()).rejects.toThrow(
            "The GitHub App installed on acme does not reach acme/site. The administrators have to add it to the installation."
        );
        expect(mocks.composeUp).not.toHaveBeenCalled();
    });
});
