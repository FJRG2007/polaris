/**
 * A workflow file read for running outside GitHub: its jobs in the order their
 * `needs` allow, and every reason it could not be run faithfully. Keys are
 * allowed one by one, so one nobody has thought about refuses the run instead
 * of being ignored.
 */

import { z } from "zod";
import { parseDocument } from "yaml";

export interface Refusal {
    /** A stable code the screen words. */
    readonly code:
        | "unreadable"
        | "key"
        | "reusable"
        | "container"
        | "services"
        | "environment"
        | "oidc"
        | "runsOn"
        | "needs";
    /** Where: a job, or a job and step. */
    readonly at: string;
    readonly detail: string;
}

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const env = z.record(scalar);

const stepSchema = z
    .object({
        id: z.string().optional(),
        name: z.string().optional(),
        if: scalar.optional(),
        run: z.string().optional(),
        uses: z.string().optional(),
        with: env.optional(),
        env: env.optional(),
        shell: z.string().optional(),
        "working-directory": z.string().optional(),
        "continue-on-error": scalar.optional(),
        "timeout-minutes": scalar.optional()
    })
    .strict()
    .refine((step) => (step.run === undefined) !== (step.uses === undefined), "A step needs run or uses");

const jobSchema = z.object({
    name: z.string().optional(),
    needs: z.union([z.string(), z.array(z.string())]).optional(),
    if: scalar.optional(),
    "runs-on": z.union([z.string(), z.array(z.string())]),
    env: env.optional(),
    defaults: z.unknown().optional(),
    steps: z.array(stepSchema).min(1).max(1000),
    strategy: z
        .object({
            matrix: z.unknown().optional(),
            "fail-fast": scalar.optional(),
            "max-parallel": scalar.optional()
        })
        .strict()
        .optional(),
    outputs: z.record(z.string()).optional(),
    permissions: z.unknown().optional(),
    concurrency: z.unknown().optional(),
    "timeout-minutes": scalar.optional(),
    "continue-on-error": scalar.optional()
});

export type Job = z.infer<typeof jobSchema> & { readonly id: string; readonly needsIds: readonly string[] };

export interface Workflow {
    readonly name: string | null;
    readonly on: unknown;
    readonly env: Record<string, string | number | boolean>;
    readonly concurrency: unknown;
    readonly permissions: unknown;
    /** Every job, each after the ones it needs. */
    readonly jobs: readonly Job[];
}

export type Read = { workflow: Workflow } | { refusals: readonly Refusal[] };

const TOP = new Set(["name", "on", "env", "defaults", "jobs", "permissions", "concurrency"]);
const JOB = new Set(Object.keys(jobSchema.shape));
const REFUSED_JOB_KEYS: Record<string, Refusal["code"]> = {
    uses: "reusable",
    container: "container",
    services: "services",
    environment: "environment"
};

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);

const wantsOidc = (permissions: unknown) =>
    permissions === "write-all" || (record(permissions) && permissions["id-token"] === "write");

/** The jobs ordered by `needs`, or the ids that cannot be: a loop, or a name
 *  that is no job. */
export function orderJobs<T extends { id: string; needsIds: readonly string[] }>(
    jobs: readonly T[]
): { ordered: T[] } | { stuck: string[] } {
    const done = new Set<string>();
    const ordered: T[] = [];
    let left = [...jobs];
    while (left.length > 0) {
        const ready = left.filter((job) => job.needsIds.every((id) => done.has(id)));
        if (ready.length === 0) return { stuck: left.map((job) => job.id) };
        for (const job of ready) {
            done.add(job.id);
            ordered.push(job);
        }
        left = left.filter((job) => !done.has(job.id));
    }
    return { ordered };
}

export function readWorkflow(text: string): Read {
    const bad = (detail: string): Read => ({ refusals: [{ code: "unreadable", at: "", detail }] });
    const doc = parseDocument(text, { merge: false });
    if (doc.errors.length > 0) return bad(doc.errors[0]!.message);
    let file: unknown;
    try {
        file = doc.toJS({ maxAliasCount: 50 });
    } catch {
        return bad("Too many aliases");
    }
    if (!record(file) || !record(file.jobs) || file.on === undefined) return bad("Needs on and jobs");

    const refusals: Refusal[] = [];
    const refuse = (code: Refusal["code"], at: string, detail: string) => refusals.push({ code, at, detail });
    for (const key of Object.keys(file)) if (!TOP.has(key)) refuse("key", "", key);
    if (file.defaults !== undefined) refuse("key", "", "defaults");
    if (wantsOidc(file.permissions)) refuse("oidc", "", "id-token");

    const jobs: Job[] = [];
    for (const [id, value] of Object.entries(file.jobs)) {
        if (!record(value)) {
            refuse("unreadable", id, "Not a job");
            continue;
        }
        const named = Object.keys(REFUSED_JOB_KEYS).filter((key) => key in value);
        for (const key of named) refuse(REFUSED_JOB_KEYS[key]!, id, key);
        if ("uses" in value) continue;
        for (const key of Object.keys(value)) if (!JOB.has(key) && !(key in REFUSED_JOB_KEYS)) refuse("key", id, key);
        if (value.defaults !== undefined) refuse("key", id, "defaults");
        if (wantsOidc(value.permissions)) refuse("oidc", id, "id-token");
        const parsed = jobSchema.safeParse(value);
        if (!parsed.success) {
            const issue = parsed.error.issues[0]!;
            refuse("unreadable", id, `${issue.path.join(".")}: ${issue.message}`);
            continue;
        }
        const runsOn = [parsed.data["runs-on"]].flat();
        const other = runsOn.find((label) => /^(windows|macos)-/i.test(label));
        if (other) refuse("runsOn", id, other);
        jobs.push({ ...parsed.data, id, needsIds: [parsed.data.needs ?? []].flat() });
    }
    if (refusals.length > 0) return { refusals };

    const order = orderJobs(jobs);
    if ("stuck" in order) return { refusals: order.stuck.map((id) => ({ code: "needs", at: id, detail: "needs" })) };
    const shared = env.safeParse(file.env ?? {});
    if (!shared.success) return bad("env must be a map of values");
    return {
        workflow: {
            name: typeof file.name === "string" ? file.name : null,
            on: file.on,
            env: shared.data,
            concurrency: file.concurrency,
            permissions: file.permissions,
            jobs: order.ordered
        }
    };
}
