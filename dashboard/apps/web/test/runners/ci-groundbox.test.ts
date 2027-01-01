// @vitest-environment node
/** The Groundbox driver against a stand-in for its API, over real HTTP. */

import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { groundboxAccount, groundboxDriver } from "@/lib/runners/backends/groundbox";

const TOKEN = "gbx_live_fixture_token";
const JIT = "Zml4dHVyZS1qaXQtY29uZmln";

interface Seen {
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
}
type Answer = { status: number; body: unknown; headers?: Record<string, string> } | "hang-up";

let server: Server;
let base = "";
let seen: Seen[] = [];
let answer: (request: Seen) => Answer;
const waits: number[] = [];
const wait = async (ms: number) => void waits.push(ms);

const runner = (over: Record<string, unknown> = {}) => ({
    id: "run-1",
    status: "queued",
    held_reason: null,
    end_reason: null,
    ...over
});
const refusal = (status: number, code: string, details?: Record<string, unknown>): Answer => ({
    status,
    body: { error: { code, message: `echo ${JIT} ${TOKEN}`, request_id: "r", details } }
});
const account = (plan = "monthly", scopes = ["ci:read", "ci:write"]) => ({
    status: 200,
    body: { team: { id: "team-1", name: "Acme", plan }, key: { scopes } }
});

beforeAll(async () => {
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            const request = { method: req.method!, url: req.url!, headers: req.headers, body };
            seen.push(request);
            const reply = answer(request);
            if (reply === "hang-up") return void req.socket.destroy();
            res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
            res.end(JSON.stringify(reply.body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    seen = [];
    waits.length = 0;
});

const config = { platform: "linux" as const, vcpus: 4, maxMinutes: 30 };
const job = { id: "job-1", name: "polaris-ci-abc", jitConfig: JIT, guard: "#!/bin/sh\nexit 0\n" };
const start = (over: Partial<Parameters<ReturnType<typeof groundboxDriver>["start"]>[0]["config"]> = {}) =>
    groundboxDriver(base, wait).start({ token: TOKEN, config: { ...config, ...over }, sealed: "", job });

describe("starting", () => {
    it("boots one runner, keeping the registration out of the stored command", async () => {
        answer = () => ({ status: 200, body: runner() });
        expect(await start()).toEqual({ externalId: "run-1", externalUrl: null });
        const [sent] = seen;
        expect(sent).toMatchObject({ method: "POST", url: "/v1/ci/runners" });
        expect(sent!.headers.authorization).toBe(`Bearer ${TOKEN}`);
        expect(sent!.headers["idempotency-key"]).toBe("job-1");
        const body = JSON.parse(sent!.body);
        expect(body).toMatchObject({
            platform: "linux",
            vcpus: 4,
            max_seconds: 1800,
            labels: { "polaris-job": "job-1", "polaris-runner": "polaris-ci-abc" }
        });
        expect(body.env.JIT_CONFIG).toBe(JIT);
        expect(body.command).not.toContain(JIT);
        expect(body.command).toContain('--jitconfig "$JIT_CONFIG"');
        expect(body.command).toContain("ACTIONS_RUNNER_HOOK_JOB_STARTED");
    });

    it("speaks PowerShell to Windows and stops if the guard cannot be written", async () => {
        answer = () => ({ status: 200, body: runner() });
        await start({ platform: "windows" });
        const { command } = JSON.parse(seen[0]!.body);
        expect(command.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
        expect(command).toContain(".\\run.cmd --jitconfig $env:JIT_CONFIG");
    });

    it("retries an unknown outcome with the same key and body", async () => {
        let calls = 0;
        answer = () => (++calls === 1 ? "hang-up" : { status: 200, body: runner() });
        await start();
        expect(seen).toHaveLength(2);
        expect(seen[1]!.body).toBe(seen[0]!.body);
        expect(seen[1]!.headers["idempotency-key"]).toBe("job-1");
    });

    it("finds by label and cancels a runner no answer ever named", async () => {
        answer = ({ method, url }) => {
            if (method === "GET") return { status: 200, body: { data: [runner({ id: "lost" })], next_cursor: null } };
            if (url.endsWith("/cancel")) return { status: 200, body: runner({ id: "lost", status: "canceled" }) };
            return { status: 502, body: {} };
        };
        await expect(start()).rejects.toMatchObject({ failure: "outage" });
        expect(seen.map((r) => r.url).slice(-2)).toEqual([
            "/v1/ci/runners?labels%5Bpolaris-job%5D=job-1",
            "/v1/ci/runners/lost/cancel"
        ]);
    });

    it("waits out a short Retry-After, and hands a long one to the cooldown", async () => {
        let calls = 0;
        answer = () =>
            ++calls === 1
                ? {
                      status: 429,
                      body: { error: { code: "rate_limited", message: "slow down" } },
                      headers: { "retry-after": "3" }
                  }
                : { status: 200, body: runner() };
        await start();
        expect(waits).toEqual([3000]);

        seen = [];
        answer = () => refusal(429, "rate_limited", { retry_after_s: 600 });
        await expect(start()).rejects.toMatchObject({ failure: "rate", retryAfterMs: 600_000 });
        expect(seen).toHaveLength(1);
    });

    it.each([
        [402, "paid_plan_required", undefined, "plan", "plan", "This needs a paid Groundbox plan"],
        [402, "spend_cap_reached", undefined, "quota", "spendCap", "spending limit"],
        [403, "forbidden", { reason: "platform_not_open" }, "platform", "platform", "not open"],
        [403, "forbidden", { reason: "size_not_open" }, "size", "size", "Pick a smaller one"],
        [403, "forbidden", { reason: "ci_runners_not_open" }, "closed", "runners", "Ask Groundbox"],
        [403, "missing_scope", undefined, "credentials", "scope", "ci:write"],
        [401, "unauthorized", undefined, "credentials", "key", "Link the account again"]
    ])("reads %i %s as a sentence with its fix", async (status, code, details, failure, problem, text) => {
        answer = () => refusal(status, code, details);
        const caught = await start().catch((error: Error) => error);
        expect(caught).toMatchObject({ failure, code: problem });
        expect((caught as Error).message).toContain(text);
        expect(seen).toHaveLength(1);
    });

    it("never puts the key or the registration into an error or a log", async () => {
        const log = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
        for (const reply of [refusal(400, "bad_request"), refusal(500, "busy"), { status: 200, body: { env: JIT } }]) {
            answer = () => reply;
            const caught = (await start().catch((error: Error) => error)) as Error;
            expect(`${caught.message} ${caught.stack}`).not.toContain(JIT);
            expect(`${caught.message} ${caught.stack}`).not.toContain(TOKEN);
        }
        for (const spy of log) {
            expect(spy).not.toHaveBeenCalled();
            spy.mockRestore();
        }
    });
});

describe("following and ending", () => {
    const state = () => groundboxDriver(base, wait).state({ token: TOKEN, config, externalId: "run-1" });

    it.each([
        ["queued", {}, "pending"],
        ["starting", {}, "pending"],
        ["running", {}, "running"],
        ["completed", {}, "done"],
        ["timed_out", { end_reason: "timed_out" }, "failed"]
    ])("maps %s", async (status, extra, phase) => {
        answer = () => ({ status: 200, body: runner({ status, ...extra }) });
        expect((await state()).phase).toBe(phase);
    });

    it("says when money is what holds a runner back", async () => {
        answer = () => ({ status: 200, body: runner({ held_reason: "spend_cap" }) });
        expect(await state()).toEqual({ phase: "pending", detail: "Groundbox spending limit or credit reached" });
    });

    const cancel = () => groundboxDriver(base, wait).cancel({ token: TOKEN, config, externalId: "run-1" });

    it("cancels, trying again when Groundbox stumbles", async () => {
        let calls = 0;
        answer = () => (++calls === 1 ? { status: 503, body: {} } : { status: 200, body: runner() });
        await cancel();
        expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(Array(2).fill("POST /v1/ci/runners/run-1/cancel"));
    });

    it("counts a runner that is already gone as canceled", async () => {
        answer = () => refusal(404, "not_found");
        await expect(cancel()).resolves.toBeUndefined();
    });
});

describe("linking and setting up", () => {
    it("names the account by its team", async () => {
        answer = () => account();
        expect(await groundboxAccount(TOKEN, base)).toEqual({ accountId: "team-1", label: "Acme" });
    });

    it("still links a key that cannot read the team, without keeping the key in its name", async () => {
        answer = ({ url }) =>
            url === "/v1/account" ? refusal(403, "missing_scope") : { status: 200, body: { data: [] } };
        const linked = await groundboxAccount(TOKEN, base);
        expect(linked.label).toMatch(/^Groundbox [0-9a-f]{6}$/);
        expect(JSON.stringify(linked)).not.toContain("fixture");
    });

    it("refuses a test key without sending it", async () => {
        await expect(groundboxAccount("gbx_test_fixture", base)).rejects.toMatchObject({ code: "testKey" });
        expect(seen).toHaveLength(0);
    });

    const setup = () =>
        groundboxDriver(base, wait).setup({
            token: TOKEN,
            config,
            key: "unused",
            writeFile: async () => {
                throw new Error("nothing is written into a repository");
            }
        });

    it("is ready once the key reads, writing nothing", async () => {
        answer = ({ url }) => (url === "/v1/account" ? account() : { status: 200, body: { data: [] } });
        expect(await setup()).toEqual(config);
        expect(seen.every((r) => r.method === "GET")).toBe(true);
    });

    it("says a free plan and a missing scope before any job", async () => {
        answer = () => account("free");
        await expect(setup()).rejects.toMatchObject({ code: "plan" });
        answer = () => account("monthly", ["ci:read"]);
        await expect(setup()).rejects.toMatchObject({ code: "scope" });
    });
});
