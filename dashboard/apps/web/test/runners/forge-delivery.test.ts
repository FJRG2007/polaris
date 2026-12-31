/**
 * A forge's webhook from the signed request to the queued run: the signature,
 * the trigger, the fork rules and the one-commit-one-run rule, with the forge's
 * API answered by a stubbed `fetch`.
 */

import { createHmac } from "node:crypto";
import { receiveDelivery } from "@/lib/forges/events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    pipeline: null as Record<string, unknown> | null,
    runs: [] as Record<string, unknown>[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        forgePipeline: { findUnique: async () => state.pipeline },
        forgeRun: {
            count: async () => 0,
            findMany: async () => [],
            createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
                const fresh = data.filter(
                    (row) => !state.runs.some((run) => run.dedupe === row.dedupe)
                );
                state.runs.push(...fresh);
                return { count: fresh.length };
            }
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({ ciphertext: Buffer.from(value), nonce: "", keyId: "1" }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString()
}));
vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: async () => "http://polaris.example",
    publicAppUrl: async () => "https://polaris.example"
}));
vi.mock("@/lib/forges/executor", () => ({
    kickForgeRuns: vi.fn(),
    publishStatus: vi.fn()
}));

const sealed = (value: string): string =>
    JSON.stringify([Buffer.from(value).toString("base64"), "", "1"]);
const SHA = "b".repeat(40);
let permission = "write";

beforeEach(() => {
    state.runs = [];
    permission = "write";
    state.pipeline = {
        id: "p1",
        repo: "me/app",
        defaultBranch: "main",
        enabled: true,
        allowForks: false,
        sealedHookKey: sealed("hook"),
        triggers: [
            { type: "pr-default-tags" },
            { type: "pr-label" },
            { type: "pr-comment" }
        ].map((trigger) => ({
            branches: [],
            ignoreBranches: [],
            paths: [],
            ignorePaths: [],
            ...trigger
        })),
        account: {
            kind: "forgejo",
            baseUrl: "https://git.example",
            login: "me",
            sealedToken: sealed("token")
        }
    };
    vi.stubGlobal("fetch", async (url: string) => {
        const side = (full: string) => ({ ref: "f", sha: SHA, repo: { full_name: full } });
        const body = url.endsWith("/permission")
            ? { permission }
            : { base: { ...side("me/app"), ref: "main" }, head: side("them/app") };
        return Response.json(body);
    });
});

function deliver(event: string, payload: unknown, secret = "hook") {
    const body = Buffer.from(JSON.stringify(payload));
    const headers = new Headers({
        "x-gitea-event": event,
        "x-gitea-signature": createHmac("sha256", secret).update(body).digest("hex")
    });
    return receiveDelivery("p1", headers, body);
}

const sender = { login: "dev", id: 2 };
const pull = (action: string, head: string, extra: Record<string, unknown> = {}) => ({
    action,
    number: 3,
    sender,
    pull_request: {
        base: { ref: "main", repo: { full_name: "me/app" } },
        head: { ref: "f", sha: SHA, repo: { full_name: head } },
        ...extra
    }
});
const push = { ref: "refs/heads/main", after: SHA, sender };
const comment = {
    action: "created",
    is_pull: true,
    issue: { number: 3 },
    comment: { id: 9, body: "run-ci" },
    sender
};

describe("forge delivery", () => {
    it("queues a signed push once, with secrets", async () => {
        expect(await deliver("push", push)).toEqual({ status: 200, queued: 1 });
        expect(await deliver("push", push)).toEqual({ status: 200, queued: 0 });
        expect(state.runs[0]).toMatchObject({ fetchRef: "refs/heads/main", secrets: true });
    });

    it("refuses a wrong signature and an unknown pipeline alike", async () => {
        expect((await deliver("push", push, "nope")).status).toBe(401);
        state.pipeline = null;
        expect((await deliver("push", push)).status).toBe(401);
        expect(state.runs).toEqual([]);
    });

    it("keeps a fork out until a writer labels it, and never gives it secrets", async () => {
        expect((await deliver("pull_request", pull("opened", "them/app"))).queued).toBe(0);
        const labeled = pull("label_updated", "them/app", { labels: [{ name: "run-ci" }] });
        permission = "read";
        expect((await deliver("pull_request", labeled)).queued).toBe(0);
        permission = "write";
        expect((await deliver("pull_request", labeled)).queued).toBe(1);
        expect(state.runs[0]).toMatchObject({ secrets: false, fetchRef: "refs/pull/3/head" });
    });

    it("runs a comment only for someone who can write", async () => {
        permission = "read";
        expect((await deliver("issue_comment", comment)).queued).toBe(0);
        permission = "admin";
        expect((await deliver("issue_comment", comment)).queued).toBe(1);
        expect(state.runs[0]).toMatchObject({ secrets: false, trigger: "pr-comment", sha: SHA });
    });
});
