/**
 * One planned job written the way the official runner's worker reads it
 * (actions/runner v2.339.1, `AgentJobRequestMessage`). Steps travel as template
 * tokens, which the worker evaluates itself as each step comes up.
 *
 * The result holds every secret the job may see. It goes to the driver
 * (`worker-driver.mjs`) and nowhere else: never into an environment, a log or
 * the database.
 *
 * Built only for a run `trustedRun` accepts. The job's own `if`, `needs` and
 * `strategy` are decided before this, by the planner.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import type { Job, Workflow } from "./workflow";
import { trustedRun, type TrustFacts } from "./trust";
import { HOLE, usesStatus, type Value } from "./expressions";

/** GitHub's own limit on a job that names none. */
const DEFAULT_TIMEOUT_MINUTES = 360;

export class JobMessageError extends Error {
    public constructor(
        /** Where: a job, or a job and step. */
        public readonly at: string,
        public readonly detail: string
    ) {
        super(`${at}: ${detail}`);
    }
}

const value: z.ZodType<Value> = z.lazy(() =>
    z.union([z.null(), z.boolean(), z.number(), z.string(), z.array(value), z.record(value)])
);
const guid = z.string().uuid();

const inputSchema = z.object({
    ids: z.object({ plan: guid, timeline: guid, job: guid }),
    /** Proves the driver's own calls are the worker's. */
    accessToken: z.string().min(16),
    /** The job's repository token. Empty for a job that gets none. */
    token: z.string(),
    secrets: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()),
    github: z.record(value).and(z.object({ repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/) })),
    vars: z.record(z.string()).default({}),
    inputs: z.record(value).default({}),
    matrix: z.record(value).default({}),
    strategy: z.record(value).default({}),
    needs: z
        .record(z.object({ result: z.enum(["success", "failure", "cancelled", "skipped"]), outputs: z.record(z.string()) }))
        .default({})
});

export type JobMessageInput = z.input<typeof inputSchema>;

type Token = string | boolean | number | { type: 2; map: { Key: string; Value: Token }[] } | { type: 3; expr: string };
type Data = string | boolean | number | null | { t: 1; a: Data[] } | { t: 2; d: { k: string; v: Data }[] };

const data = (of: Value): Data => {
    if (Array.isArray(of)) return { t: 1, a: of.map(data) };
    if (of !== null && typeof of === "object") return { t: 2, d: Object.entries(of).map(([k, v]) => ({ k, v: data(v) })) };
    return of;
};

const quoted = (text: string) => text.replaceAll("'", "''");

/** A workflow value as a token: a literal, or the expression it holds. Text
 *  around `${{ }}` becomes one `format()` call, as GitHub writes it. */
export function token(of: string | number | boolean, at: string): Token {
    if (typeof of !== "string") return of;
    const holes = [...of.matchAll(HOLE)];
    if (holes.length === 0) {
        if (of.includes("${{")) throw new JobMessageError(at, "Unclosed expression");
        return of;
    }
    const inner = holes.map((hole) => (hole[1] ?? "").trim());
    for (const source of inner) readable(source, at);
    const first = holes[0]!;
    if (holes.length === 1 && first[0] === of.trim()) return { type: 3, expr: inner[0]! };
    let format = "";
    let from = 0;
    const literal = (text: string) => quoted(text).replaceAll("{", "{{").replaceAll("}", "}}");
    holes.forEach((hole, index) => {
        format += `${literal(of.slice(from, hole.index))}{${index}}`;
        from = (hole.index ?? 0) + hole[0].length;
    });
    format += literal(of.slice(from));
    return { type: 3, expr: `format('${format}', ${inner.join(", ")})` };
}

function readable(source: string, at: string): boolean {
    try {
        return usesStatus(source);
    } catch (error) {
        throw new JobMessageError(at, error instanceof Error ? error.message : "Unreadable expression");
    }
}

const mapping = (of: Record<string, string | number | boolean>, at: string): Token => ({
    type: 2,
    map: Object.entries(of).map(([key, item]) => ({ Key: key, Value: token(item, `${at}.${key}`) }))
});

/** An `if:` as the worker evaluates it: one without a status function of its
 *  own also requires success, which GitHub's service adds, not the worker. */
function stepCondition(of: string | number | boolean | undefined, at: string): string {
    const text = String(of ?? "").trim();
    if (!text) return "success()";
    const whole = [...text.matchAll(HOLE)];
    if (text.includes("${{") && !(whole.length === 1 && whole[0]![0] === text)) {
        throw new JobMessageError(at, "Text around ${{ }} in if");
    }
    const source = (whole[0]?.[1] ?? text).trim();
    return readable(source, at) ? source : `success() && (${source})`;
}

function reference(uses: string, at: string) {
    if (uses.startsWith("docker://")) throw new JobMessageError(at, "Container actions (docker://)");
    if (uses.startsWith("./")) return { type: "repository", repositoryType: "self", path: uses.slice(2) };
    const match = /^([\w.-]+\/[\w.-]+)(?:\/([^@]+))?@([^@\s]+)$/.exec(uses);
    if (!match || uses.includes("${{")) throw new JobMessageError(at, `uses: ${uses}`);
    const [, name, path, ref] = match;
    return { type: "repository", repositoryType: "GitHub", name, ref, ...(path ? { path } : {}) };
}

/** A step's id differs from the job's and from every other step's (the worker
 *  names a log file after each), and is the same every time the job is built. */
function stepId(jobId: string, index: number): string {
    const hex = createHash("sha256").update(`${jobId}/${index}`).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function steps(job: Job, jobId: string) {
    let unnamed = 0;
    return job.steps.map((step, index) => {
        const at = `${job.id}.steps[${index}]`;
        const script = step.run !== undefined;
        if (script && step.with !== undefined) throw new JobMessageError(at, "with on a run step");
        if (!script && (step.shell !== undefined || step["working-directory"] !== undefined)) {
            throw new JobMessageError(at, "shell or working-directory on a uses step");
        }
        const inputs = script
            ? {
                  script: step.run!,
                  ...(step.shell === undefined ? {} : { shell: step.shell }),
                  ...(step["working-directory"] === undefined ? {} : { workingDirectory: step["working-directory"] })
              }
            : (step.with ?? {});
        const limit = step["timeout-minutes"];
        const carryOn = step["continue-on-error"];
        // The worker cuts a fraction off, and zero means no limit at all.
        if (typeof limit === "number" && !(Number.isInteger(limit) && limit > 0)) {
            throw new JobMessageError(at, "timeout-minutes must be a whole number of minutes");
        }
        if (typeof limit === "string" && !limit.includes("${{")) {
            throw new JobMessageError(at, "timeout-minutes must be a number");
        }
        return {
            type: "action",
            id: stepId(jobId, index),
            name: `__${index + 1}`,
            contextName: step.id ?? `__run_${++unnamed}`,
            displayNameToken: token(step.name ?? `Run ${(step.run ?? step.uses!).trim().split("\n")[0]}`, `${at}.name`),
            condition: stepCondition(step.if, `${at}.if`),
            reference: script ? { type: "script" } : reference(step.uses!, at),
            inputs: mapping(inputs, at),
            ...(step.env ? { environment: mapping(step.env, `${at}.env`) } : {}),
            ...(carryOn === undefined ? {} : { continueOnError: token(carryOn, `${at}.continue-on-error`) }),
            ...(limit === undefined ? {} : { timeoutInMinutes: token(limit, `${at}.timeout-minutes`) })
        };
    });
}

/** The job's own time limit. GitHub's service enforces it, not the worker, so
 *  the driver does. */
function jobTimeout(job: Job): number {
    const limit = job["timeout-minutes"];
    if (limit === undefined) return DEFAULT_TIMEOUT_MINUTES;
    if (typeof limit !== "number" || !(limit > 0)) {
        throw new JobMessageError(job.id, "timeout-minutes on a job must be a number");
    }
    return Math.min(limit, DEFAULT_TIMEOUT_MINUTES);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function buildJobMessage(trust: TrustFacts, workflow: Workflow, job: Job, input: JobMessageInput) {
    if (!trustedRun(trust)) throw new JobMessageError(job.id, "This run is not trusted");
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        // The path only: a value could be a secret.
        throw new JobMessageError(job.id, `Bad input at ${issue.path.join(".")}`);
    }
    const { ids, accessToken, github, secrets, needs, ...given } = parsed.data;
    const secret = (of: string) => ({ value: of, isSecret: true });
    const all = [accessToken, given.token, ...Object.values(secrets)];
    // The worker masks each secret whole; its lines have to be masked one by one.
    const lines = all.flatMap((of) => (of.includes("\n") ? of.split(/\r?\n/) : [])).filter((line) => line.trim());

    return {
        messageType: "RunnerJobRequest",
        plan: { planId: ids.plan, scopeIdentifier: ids.plan, planType: "Build", version: 12 },
        timeline: { id: ids.timeline },
        jobId: ids.job,
        jobName: job.id,
        jobDisplayName: job.name ?? job.id,
        requestId: 1,
        polarisTimeoutMinutes: jobTimeout(job),
        resources: {
            endpoints: [
                {
                    name: "SystemVssConnection",
                    // The driver puts its own address here.
                    url: "http://127.0.0.1/",
                    authorization: { scheme: "OAuth", parameters: { AccessToken: accessToken } },
                    data: {}
                }
            ]
        },
        variables: {
            ...Object.fromEntries(Object.entries(secrets).map(([name, of]) => [name, secret(of)])),
            "system.github.job": { value: job.id },
            "system.github.token": secret(given.token)
        },
        mask: lines.map((line) => ({ type: "regex", value: escaped(line) })),
        contextData: {
            github: data(github as Value),
            needs: data(needs),
            strategy: data(given.strategy),
            matrix: data(given.matrix),
            vars: data(given.vars),
            inputs: data(given.inputs)
        },
        // Later wins: the job's env over the workflow's.
        environmentVariables: [workflow.env, job.env ?? {}]
            .filter((env) => Object.keys(env).length > 0)
            .map((env) => mapping(env, `${job.id}.env`)),
        ...(job.outputs ? { jobOutputs: mapping(job.outputs, `${job.id}.outputs`) } : {}),
        steps: steps(job, ids.job)
    };
}

export type JobMessage = ReturnType<typeof buildJobMessage>;
