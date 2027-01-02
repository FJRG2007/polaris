/**
 * What a connector's page may ask for: only the owner's connector, only the
 * tools its server offers pages, and under the answer the person set for each.
 */

import { APP_MIME } from "@/lib/polar/connectors/app-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "0190a000-0000-7000-8000-000000000001";
const ELSEWHERE = "0190a000-0000-7000-8000-000000000002";

const state = vi.hoisted(() => ({
    lockdown: false,
    policies: {} as Record<string, string>,
    calls: [] as unknown[][]
}));

vi.mock("@polaris/auth", () => ({ polarLockdownOn: async () => state.lockdown }));
vi.mock("@/lib/polar/access", () => ({
    polarCaller: async () => ({ id: "11111111-1111-4111-8111-111111111111", viewingAs: null }),
    polarAccessFor: async () => ({ connectors: true })
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/polar/connectors/store", () => {
    const tool = (name: string, readOnly: boolean, app: object | undefined) => ({
        name,
        title: null,
        description: "",
        inputSchema: { type: "object", properties: { q: { type: "string" } } },
        readOnly,
        destructive: !readOnly,
        app
    });
    return {
        ownConnector: async (_owner: string, id: string) =>
            id === "0190a000-0000-7000-8000-000000000001"
                ? {
                      row: {
                          id,
                          name: "Linear",
                          enabled: true,
                          policies: state.policies,
                          tools: [
                              tool("read", true, { uri: null, model: false, app: true }),
                              tool("write", false, { uri: null, model: true, app: true }),
                              tool("model_only", true, { uri: null, model: true, app: false }),
                              tool("older", true, undefined)
                          ]
                      },
                      secret: null
                  }
                : null
    };
});
vi.mock("@/lib/polar/connectors/session", () => ({
    ConnectorError: class extends Error {
        constructor(readonly code: string) {
            super(code);
        }
    },
    callConnectorTool: async (...args: unknown[]) => {
        state.calls.push(args);
        return { content: [], structuredContent: { ok: 1 } };
    },
    readConnectorResource: async (_owner: string, _id: string, uri: string) => ({
        contents: [{ uri, mimeType: uri === "ui://x" ? APP_MIME : "text/plain", text: "<p>" }]
    })
}));

const { POST } = await import("@/app/api/polar/connectors/[id]/app/route");

const ask = async (body: unknown, id = ID) => {
    const response = await POST(
        new Request("https://polaris.example.test/x", {
            method: "POST",
            body: JSON.stringify(body)
        }),
        { params: Promise.resolve({ id }) }
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

beforeEach(() => {
    state.lockdown = false;
    state.policies = {};
    state.calls = [];
});

describe("a connector's page asking its server", () => {
    it("opens its page, and nothing that is not one", async () => {
        expect((await ask({ op: "open", uri: "ui://x" })).body).toMatchObject({
            page: { html: "<p>" }
        });
        expect((await ask({ op: "open", uri: "ui://y" })).body).toEqual({ error: "no_page" });
        expect((await ask({ op: "open", uri: "https://x" })).status).toBe(400);
    });

    it("runs a read at once, as the person", async () => {
        const answer = await ask({ op: "call", tool: "read", input: { q: "a" } });
        expect(answer.body).toEqual({ result: { content: [], structuredContent: { ok: 1 } } });
        expect(state.calls[0]!.slice(0, 4)).toEqual([OWNER, ID, "read", { q: "a" }]);
    });

    it("waits for the person before a tool that asks", async () => {
        const call = { op: "call", tool: "write", input: {} };
        expect(await ask(call)).toEqual({
            status: 409,
            body: {
                error: "needs_approval",
                name: "mcp_linear__write",
                title: "Linear: write",
                destructive: true
            }
        });
        expect(state.calls).toEqual([]);
        expect((await ask({ ...call, approved: true })).status).toBe(200);
        state.policies = { write: "allow" };
        expect((await ask(call)).status).toBe(200);
    });

    it("refuses what the person blocked, approved or not, and what is not for pages", async () => {
        state.policies = { write: "block" };
        for (const tool of ["write", "model_only", "older", "gone"]) {
            expect((await ask({ op: "call", tool, approved: true })).status).toBe(403);
        }
        expect(state.calls).toEqual([]);
    });

    it("refuses input that does not fit, another's connector, and lockdown", async () => {
        expect((await ask({ op: "call", tool: "read", input: { q: 3 } })).status).toBe(400);
        expect((await ask({ op: "call", tool: "read" }, ELSEWHERE)).status).toBe(404);
        state.lockdown = true;
        expect((await ask({ op: "call", tool: "read" })).body).toEqual({ error: "lockdown" });
    });
});
