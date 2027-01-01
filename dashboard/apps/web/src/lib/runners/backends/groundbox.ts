/**
 * Booting a one-job runner on a Groundbox virtual machine.
 *
 * Runners API: groundbox.dev/docs/ci/runners-api and groundbox.dev/openapi.json.
 * One call boots a fresh VM, runs one command and destroys it. The images carry
 * GitHub's runner, so nothing is downloaded: the command starts it with the
 * job's just-in-time configuration. Everything secret travels in `env`, which
 * Groundbox encrypts and never answers back; the command is stored and shown, so
 * it names variables only. Nothing is written into any repository.
 *
 * An answer is never echoed into an error: errors carry Polaris' own sentences,
 * picked by the code Groundbox gave.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import { CiProviderError } from "./http";
import type { CiDriver, CiRunState } from "./driver";
import { classifyCiFailure, type CiFailure, type GroundboxConfig } from "@polaris/core";

export const GROUNDBOX_API = "https://api.groundbox.dev/v1";

/** Sends of one request: the first and the retries. */
const ATTEMPTS = 3;
/** The longest a pass waits out a Retry-After; longer cools the account instead. */
const WAIT_MOST_MS = 10_000;
const ENDED = ["completed", "failed", "canceled", "timed_out"];

const createSchema = z
    .object({
        platform: z.enum(["linux", "arm64", "macos", "windows"]),
        vcpus: z.number().int().positive(),
        command: z.string().min(1).max(32_768),
        env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()),
        labels: z.record(z.string().min(1).max(64), z.string().max(512)),
        max_seconds: z.number().int().min(60).max(21_600)
    })
    .strict();

const runnerSchema = z.object({
    id: z.string().min(1).max(100),
    status: z.enum(["queued", "starting", "running", "completed", "failed", "canceled", "timed_out"]),
    held_reason: z.string().nullish(),
    end_reason: z.string().nullish()
});
const listSchema = z.object({ data: z.array(runnerSchema), next_cursor: z.string().nullish() });
const accountSchema = z.object({
    team: z.object({ id: z.string().min(1), name: z.string(), plan: z.string() }),
    key: z.object({ scopes: z.array(z.string()).nullish() }).nullish()
});
const errorSchema = z.object({
    error: z.object({ code: z.string().max(60), details: z.record(z.string(), z.unknown()).nullish() })
});

/** Why Groundbox refused, as the screens translate it. */
export type GroundboxProblem =
    | "key"
    | "scope"
    | "testKey"
    | "plan"
    | "balance"
    | "spendCap"
    | "runners"
    | "platform"
    | "size";

const PROBLEMS: Record<GroundboxProblem, { failure: CiFailure; message: string }> = {
    key: { failure: "credentials", message: "Groundbox refused the API key. Link the account again" },
    scope: { failure: "credentials", message: "This Groundbox key needs the ci:read and ci:write scopes" },
    testKey: { failure: "credentials", message: "This is a Groundbox test key. Use a live key" },
    plan: { failure: "plan", message: "This needs a paid Groundbox plan" },
    balance: { failure: "quota", message: "The Groundbox balance is used up. Add credit at Groundbox" },
    spendCap: { failure: "quota", message: "A Groundbox spending limit was reached. Raise it at Groundbox" },
    runners: { failure: "closed", message: "Runners are not open for your Groundbox team yet. Ask Groundbox" },
    platform: { failure: "platform", message: "That system is not open for your Groundbox team yet" },
    size: { failure: "size", message: "That size is not open for your Groundbox team yet. Pick a smaller one" }
};

const refusal = (problem: GroundboxProblem, status: number | null) =>
    new CiProviderError(PROBLEMS[problem].failure, status, PROBLEMS[problem].message, { code: problem });

const CODES: Record<string, GroundboxProblem> = {
    paid_plan_required: "plan",
    insufficient_balance: "balance",
    spend_cap_reached: "spendCap",
    missing_scope: "scope"
};
/** The `details.reason` of a 403 `forbidden`. */
const REASONS: Record<string, GroundboxProblem> = {
    ci_runners_not_open: "runners",
    platform_not_open: "platform",
    size_not_open: "size",
    test_key: "testKey"
};

function problemOf(status: number, code: string, reason: string): GroundboxProblem | null {
    if (status === 401) return "key";
    return CODES[code] ?? (status === 403 ? (REASONS[reason] ?? null) : null);
}

/** Retry-After in milliseconds, from the header or the body. */
function retryAfter(header: string | null, details: Record<string, unknown> | null | undefined): number | undefined {
    const seconds = Number(header ?? details?.retry_after_s ?? Number.NaN);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

export function groundboxApi(
    base = GROUNDBOX_API,
    wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
) {
    /** One request. Retried when the outcome is unknown or the wait is short;
     *  safe, since a create always carries an Idempotency-Key and the same body. */
    async function request<T>(
        token: string,
        path: string,
        schema: z.ZodType<T>,
        init: { method?: string; body?: string; idempotencyKey?: string } = {}
    ): Promise<T> {
        for (let attempt = 1; ; attempt += 1) {
            let error: CiProviderError;
            let pause = 500 * attempt;
            try {
                const res = await fetch(`${base}${path}`, {
                    method: init.method ?? "GET",
                    headers: {
                        Authorization: `Bearer ${token}`,
                        Accept: "application/json",
                        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
                        ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {})
                    },
                    body: init.body,
                    cache: "no-store",
                    redirect: "error",
                    signal: AbortSignal.timeout(15_000)
                });
                const body: unknown = await res.json().catch(() => null);
                if (res.ok) {
                    const parsed = schema.safeParse(body);
                    if (parsed.success) return parsed.data;
                    throw new CiProviderError("outage", res.status, "Groundbox answered in a shape Polaris cannot read");
                }
                const failed = errorSchema.safeParse(body);
                const code = failed.success ? failed.data.error.code : "";
                const details = failed.success ? failed.data.error.details : null;
                const problem = problemOf(res.status, code, String(details?.reason ?? ""));
                if (problem) throw refusal(problem, res.status);
                const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), details) : undefined;
                error = new CiProviderError(
                    classifyCiFailure(res.status, ""),
                    res.status,
                    `Groundbox answered ${res.status}${/^[a-z_]+$/.test(code) ? ` (${code})` : ""}`,
                    { retryAfterMs: after }
                );
                // `conflict`: the first request with this key is still running.
                const again = res.status === 429 || res.status >= 500 || code === "conflict";
                if (!again || (after ?? 0) > WAIT_MOST_MS) throw error;
                pause = after ?? pause;
            } catch (caught) {
                if (caught instanceof CiProviderError) throw caught;
                error = new CiProviderError("outage", null, "Groundbox did not answer");
            }
            if (attempt >= ATTEMPTS) throw error;
            await wait(pause);
        }
    }

    const list = (token: string, query: string) => request(token, `/ci/runners?${query}`, listSchema);

    async function cancel(token: string, id: string): Promise<void> {
        try {
            await request(token, `/ci/runners/${encodeURIComponent(id)}/cancel`, runnerSchema, { method: "POST" });
        } catch (caught) {
            // Gone is as good as canceled.
            if (!(caught instanceof CiProviderError && caught.status === 404)) throw caught;
        }
    }

    return { request, list, cancel };
}

/** Whose key this is. Reading the team needs account:read, which a key may not
 *  have; such a key is told apart by itself. */
export async function groundboxAccount(token: string, base?: string): Promise<{ accountId: string; label: string }> {
    if (token.startsWith("gbx_test_")) throw refusal("testKey", null);
    const api = groundboxApi(base);
    try {
        const me = await api.request(token, "/account", accountSchema);
        return { accountId: me.team.id, label: me.team.name || "Groundbox" };
    } catch (caught) {
        if (!(caught instanceof CiProviderError && caught.code === "scope")) throw caught;
    }
    await api.list(token, "limit=1");
    const id = createHash("sha256").update(token).digest("hex").slice(0, 16);
    return { accountId: id, label: `Groundbox ${id.slice(0, 6)}` };
}

/** The job-started hook is written on the machine before the runner starts, so
 *  what a pool refuses is refused here too. A step that fails stops the rest:
 *  a runner never starts without it. */
function commandFor(platform: GroundboxConfig["platform"]): string {
    if (platform === "windows") {
        return [
            "$ErrorActionPreference = 'Stop'",
            "Set-Location C:\\actions-runner",
            "$guard = Join-Path $PWD 'polaris-guard.sh'",
            "[IO.File]::WriteAllBytes($guard, [Convert]::FromBase64String($env:POLARIS_GUARD))",
            "$env:ACTIONS_RUNNER_HOOK_JOB_STARTED = $guard",
            "$env:POLARIS_GUARD = $null",
            ".\\run.cmd --jitconfig $env:JIT_CONFIG"
        ].join("; ");
    }
    return [
        "cd ~/actions-runner",
        `printf '%s' "$POLARIS_GUARD" | base64 --decode > polaris-guard.sh`,
        "chmod 700 polaris-guard.sh",
        `export ACTIONS_RUNNER_HOOK_JOB_STARTED="$PWD/polaris-guard.sh"`,
        "unset POLARIS_GUARD",
        `./run.sh --jitconfig "$JIT_CONFIG"`
    ].join(" && ");
}

export function groundboxDriver(base?: string, wait?: (ms: number) => Promise<unknown>): CiDriver<GroundboxConfig> {
    const api = groundboxApi(base, wait);
    return {
        prebuilt: true,

        async setup({ token, config }) {
            if (token.startsWith("gbx_test_")) throw refusal("testKey", null);
            const me = await api.request(token, "/account", accountSchema).catch((caught: unknown) => {
                if (caught instanceof CiProviderError && caught.code === "scope") return null;
                throw caught;
            });
            if (me?.team.plan === "free") throw refusal("plan", null);
            if (me?.key?.scopes && !me.key.scopes.includes("ci:write")) throw refusal("scope", null);
            await api.list(token, "limit=1");
            return config;
        },

        async start({ token, config, job }) {
            if (!job) throw new CiProviderError("setup", null, "There is no job to start");
            const body = JSON.stringify(
                createSchema.parse({
                    platform: config.platform,
                    vcpus: config.vcpus,
                    command: commandFor(config.platform),
                    env: { JIT_CONFIG: job.jitConfig, POLARIS_GUARD: Buffer.from(job.guard).toString("base64") },
                    labels: { "polaris-job": job.id, "polaris-runner": job.name },
                    max_seconds: config.maxMinutes * 60
                })
            );
            try {
                const run = await api.request(token, "/ci/runners", runnerSchema, {
                    method: "POST",
                    body,
                    idempotencyKey: job.id
                });
                return { externalId: run.id, externalUrl: null };
            } catch (caught) {
                // The machine may exist although no answer said so: found by its
                // label and ended, so it does not sit there being billed.
                if (caught instanceof CiProviderError && caught.failure === "outage") {
                    const left = await api
                        .list(token, `labels%5Bpolaris-job%5D=${encodeURIComponent(job.id)}`)
                        .catch(() => null);
                    for (const run of left?.data ?? []) {
                        if (!ENDED.includes(run.status)) await api.cancel(token, run.id).catch(() => undefined);
                    }
                }
                throw caught;
            }
        },

        async state({ token, externalId }): Promise<CiRunState> {
            const run = await api.request(token, `/ci/runners/${encodeURIComponent(externalId)}`, runnerSchema);
            if (run.status === "completed") return { phase: "done" };
            if (run.status === "running") return { phase: "running" };
            const money = [run.held_reason, run.end_reason].some(
                (reason) => reason === "spend_cap" || reason === "out_of_credit"
            );
            const detail = money ? "Groundbox spending limit or credit reached" : undefined;
            if (ENDED.includes(run.status)) {
                return { phase: "failed", detail: detail ?? `Groundbox ended the runner: ${run.end_reason ?? run.status}` };
            }
            return { phase: "pending", detail };
        },

        async cancel({ token, externalId }) {
            await api.cancel(token, externalId);
        }
    };
}
