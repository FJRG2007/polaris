// @vitest-environment node
/**
 * Which run a GitHub job speaks for on its first call.
 *
 * It claims the oldest run no job has claimed, and a server run waiting for a
 * slot looked like one: the job took its instructions and marked it started.
 */

import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface Row {
    id: string;
    execution: string;
    githubRunId: string | null;
}

const state = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findFirst: async ({
                where
            }: {
                where: { githubRunId: string | null; execution?: { not: string } };
            }) => {
                const row = (state.rows as Row[]).find(
                    (run) =>
                        run.githubRunId === where.githubRunId &&
                        (!where.execution || run.execution !== where.execution.not)
                );
                if (!row) return null;
                return {
                    id: row.id,
                    state: "queued",
                    repoId: "repo-1",
                    repo: {
                        repoFullName: "acme/widgets",
                        ownerId: "owner-1",
                        installationId: "1"
                    }
                };
            }
        }
    }
}));

import { authenticateRun } from "@/lib/agents/agent-auth";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function jobHeaders(): Headers {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
        iss: "https://token.actions.githubusercontent.com",
        aud: "polaris-agents",
        exp: Math.floor(Date.now() / 1000) + 600,
        repository: "acme/widgets",
        run_id: "42"
    };
    const body = `${encode({ alg: "RS256", kid: "fixture" })}.${encode(claims)}`;
    const signature = createSign("RSA-SHA256").update(body).sign(privateKey, "base64url");
    return new Headers({ authorization: `Bearer ${body}.${signature}` });
}

beforeEach(() => {
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture" };
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ keys: [jwk] }))
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
});

it("skips a server run waiting for its slot", async () => {
    state.rows = [
        { id: "server", execution: "server", githubRunId: null },
        { id: "job", execution: "actions", githubRunId: null }
    ];
    expect((await authenticateRun(jobHeaders()))?.runId).toBe("job");
});

it("claims nothing when only server runs are open", async () => {
    state.rows = [{ id: "server", execution: "server", githubRunId: null }];
    expect(await authenticateRun(jobHeaders())).toBeNull();
});
