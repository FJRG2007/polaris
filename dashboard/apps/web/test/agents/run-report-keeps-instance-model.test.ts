// @vitest-environment node
/**
 * A run on a model this instance serves keeps that model on its row when it
 * reports the endpoint's name for it. A run put back in the queue reads its
 * model from the row, and the endpoint's name is not one Polaris hands an
 * endpoint for - which is how a review failed asking for gateway settings.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const row = vi.hoisted(() => ({ model: "" }));
const updateMany = vi.hoisted(() => vi.fn(async (_args: { data: Record<string, unknown> }) => ({ count: 1 })));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: async () => ({
                githubRunId: null,
                error: null,
                report: null,
                mode: "Review",
                prNumber: 7,
                model: row.model
            }),
            updateMany
        }
    }
}));
vi.mock("@/lib/agents/agent-auth", () => ({
    authenticateRun: async () => ({ runId: "run-1", repoId: "repo-1", repoFullName: "acme/widgets" })
}));

import { PATCH } from "@/app/api/agents/workflow-run/[runId]/route";

async function report(model: string): Promise<Record<string, unknown>> {
    const response = await PATCH(
        new Request("https://polaris.example/", {
            method: "PATCH",
            body: JSON.stringify({ model, inputTokens: 10 })
        }),
        { params: Promise.resolve({ runId: "run-1" }) }
    );
    expect(response.status).toBe(200);
    return updateMany.mock.calls[0]![0].data;
}

beforeEach(() => updateMany.mockClear());

describe("the model a run reports", () => {
    it("leaves an instance model as it was stored", async () => {
        row.model = "polaris/chatgpt-plan.acct-1/gpt-fixture";
        const data = await report("openai-compatible/chatgpt-plan.acct-1/gpt-fixture");
        expect(data.model).toBeUndefined();
        expect(data.tokensIn).toBe(10);
    });

    it("records the model a provider run actually ran on", async () => {
        row.model = "auto";
        expect((await report("anthropic/claude-fixture")).model).toBe("anthropic/claude-fixture");
    });
});
