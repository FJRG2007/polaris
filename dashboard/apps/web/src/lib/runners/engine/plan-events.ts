/**
 * Recorded events into runs: the workflows of the commit that the event starts,
 * once each. One that could not run faithfully is kept as a refused run that
 * says why, before anything of it starts.
 */

import { parse } from "yaml";
import { prisma } from "@polaris/db";
import { github } from "../ci-repos";
import { readArchive } from "./archive";
import { keepCommit } from "./code-store";
import { unsupportedUse } from "./action-store";
import { triggers, type TriggerEvent } from "./triggers";
import { readWorkflow, type Workflow } from "./workflow";
import { concurrency, githubContext, references, runsHere, tokenPermissions, type RunContext } from "./plan";
import { allowedBy, EngineRefusal, heldSecrets, poolLabels, repositoryVariables, servingPools } from "./serving";

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
/** An event Polaris never got to, or that GitHub took care of, is let go. */
const GIVE_UP_MS = 24 * 60 * 60 * 1000;

type EventRow = Awaited<ReturnType<typeof unplanned>>[number];

const unplanned = (repoKeys: string[]) =>
    prisma.runnerEngineEvent.findMany({
        where: { plannedAt: null, repoKey: { in: repoKeys } },
        orderBy: { createdAt: "asc" },
        take: 20
    });

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);

async function api(repoKey: string, path: string): Promise<unknown> {
    const [owner = "", repo = ""] = repoKey.split("/");
    const res = await github({ owner, repo }, path);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res.json();
}

/** The workflows GitHub did make a run of for this commit, which stay its own. */
async function ranOnGithub(event: EventRow): Promise<Set<string>> {
    const body = (await api(event.repoKey, `/actions/runs?head_sha=${event.sha}&per_page=100`).catch(
        () => null
    )) as { workflow_runs?: Array<{ path?: unknown; event?: unknown }> } | null;
    return new Set(
        (body?.workflow_runs ?? []).flatMap((run) =>
            run.event === event.name && typeof run.path === "string" ? [run.path.split("@")[0]!] : []
        )
    );
}

/** A pull request's files, or null when not all of them can be had. */
async function changedFiles(event: EventRow): Promise<string[] | null> {
    if (event.name !== "pull_request" || event.number === null) return null;
    const files: string[] = [];
    for (let page = 1; page <= 3; page++) {
        const list = (await api(
            event.repoKey,
            `/pulls/${event.number}/files?per_page=100&page=${page}`
        ).catch(() => null)) as Array<{ filename?: unknown }> | null;
        if (!Array.isArray(list)) return null;
        for (const entry of list) if (typeof entry.filename === "string") files.push(entry.filename);
        if (list.length < 100) return files;
    }
    return null;
}

const filtersPaths = (on: unknown, name: string) => {
    const filters = record(on) ? on[name] : null;
    return record(filters) && ("paths" in filters || "paths-ignore" in filters);
};

/** Everything that would keep a workflow from running as it does on GitHub. */
async function refusalOf(event: EventRow, workflow: Workflow, context: RunContext): Promise<void> {
    const pools = await servingPools(event.repoKey);
    if (pools.length === 0) throw new EngineRefusal("No pool that runs jobs in containers serves this repository.");
    const pool = pools[0]!;
    await allowedBy(pool, event.repoKey, event.name);
    const secrets = await heldSecrets(pool, event.repoKey);
    const vars = (context.facts.vars ?? {}) as Record<string, string>;

    const read = references(
        { env: workflow.env, concurrency: workflow.concurrency, jobs: workflow.jobs },
        context,
        event.repoKey
    );
    if (read.missing.length > 0) throw new EngineRefusal(`Polaris does not have ${read.missing.join(", ")}`);
    const absent = read.secrets.filter((name) => !(name.toUpperCase() in upper(secrets)));
    if (absent.length > 0) {
        throw new EngineRefusal(`No copy of the secret ${absent.join(", ")} is kept in Polaris`);
    }
    const unset = read.vars.filter((name) => !(name.toUpperCase() in upper(vars)));
    if (unset.length > 0) throw new EngineRefusal(`The variable ${unset.join(", ")} could not be read`);

    for (const job of workflow.jobs) {
        tokenPermissions(workflow, job);
        for (const step of job.steps) {
            const why = step.uses === undefined ? null : unsupportedUse(step.uses);
            if (why) throw new EngineRefusal(why);
        }
        const runsOn = [job["runs-on"]].flat();
        if (runsOn.some((label) => label.includes("${{"))) continue;
        if (!pools.some((each) => runsHere(runsOn, poolLabels(each)))) {
            throw new EngineRefusal(`No pool here serves runs-on: ${runsOn.join(", ")}`);
        }
    }
}

const upper = (of: Record<string, string>) =>
    Object.fromEntries(Object.entries(of).map(([name, value]) => [name.toUpperCase(), value]));

interface Planned {
    readonly workflow: string;
    readonly source: string;
    readonly refused: string | null;
    readonly group: string | null;
    readonly cancelInProgress: boolean;
}

/** One workflow file against the event: null when the event does not start it. */
async function planFile(
    event: EventRow,
    path: string,
    source: string,
    context: RunContext,
    files: () => Promise<string[] | null>
): Promise<Planned | null> {
    const refused = (reason: string): Planned => ({
        workflow: path,
        source,
        refused: reason,
        group: null,
        cancelInProgress: false
    });
    let on: unknown;
    try {
        on = (parse(source, { maxAliasCount: 50 }) as { on?: unknown } | null)?.on;
    } catch {
        return refused("The workflow cannot be read");
    }
    const at: TriggerEvent = {
        name: event.name as TriggerEvent["name"],
        ref: event.name === "pull_request" ? (event.baseRef ?? "") : event.ref,
        action: event.action ?? undefined,
        files: filtersPaths(on, event.name) ? await files() : null
    };
    try {
        if (!triggers(on, at)) return null;
    } catch (error) {
        return refused(error instanceof Error ? error.message : "The trigger cannot be read");
    }
    if (filtersPaths(on, event.name) && at.files === null && !event.ref.startsWith("refs/tags/")) {
        return refused("The files this event changed are not known, so its paths filter cannot be applied");
    }
    const read = readWorkflow(source);
    if ("refusals" in read) {
        return refused(read.refusals.map((r) => `${r.at ? `${r.at}: ` : ""}${r.detail} is not supported`).join("; "));
    }
    const workflow = read.workflow;
    try {
        await refusalOf(event, workflow, context);
        const github = githubContext(
            { id: event.id, number: 1, repoKey: event.repoKey },
            workflow.name ?? path,
            context,
            ""
        );
        const group = concurrency(workflow.concurrency, {
            github,
            vars: (context.facts.vars ?? {}) as Record<string, string>,
            inputs: {}
        });
        return {
            workflow: path,
            source,
            refused: null,
            group: group?.group ?? null,
            cancelInProgress: group?.cancelInProgress ?? false
        };
    } catch (error) {
        return refused(error instanceof Error ? error.message : "The workflow cannot be run");
    }
}

/** A newer run takes a group's one waiting place, and ends the running one when
 *  the workflow asks for that. */
async function takeGroup(repoKey: string, runId: string, group: string, cancel: boolean): Promise<void> {
    const others = { repoKey, concurrencyGroup: group, id: { not: runId } };
    await prisma.runnerEngineRun.updateMany({
        where: { ...others, state: "queued" },
        data: { state: "done", result: "cancelled", finishedAt: new Date() }
    });
    if (!cancel) return;
    const running = await prisma.runnerEngineRun.findMany({
        where: { ...others, state: "running" },
        select: { id: true }
    });
    const ids = running.map((run) => run.id);
    if (ids.length === 0) return;
    const now = new Date();
    await prisma.runnerEngineRun.updateMany({ where: { id: { in: ids } }, data: { cancelRequestedAt: now } });
    await prisma.runnerEngineJob.updateMany({
        where: { runId: { in: ids }, state: { in: ["starting", "running"] } },
        data: { cancelRequestedAt: now }
    });
}

async function planEvent(event: EventRow): Promise<void> {
    const archive = await keepCommit(event.repoKey, event.sha);
    const found = await readArchive(archive, (path) => WORKFLOW_FILE.test(path));
    const facts = record(event.facts) ? { ...event.facts } : {};
    const wanted = [...found.values()].some((source) => /(?<![\w.])vars[.[]/.test(source));
    // Without GitHub there are none, and a workflow reading one is refused.
    facts.vars = wanted ? await repositoryVariables(event.repoKey).catch(() => ({})) : {};
    const context: RunContext = {
        event: event.name,
        ref: event.ref,
        sha: event.sha,
        baseRef: event.baseRef,
        number: event.number,
        action: event.action,
        facts
    };
    const taken = await ranOnGithub(event);
    let files: Promise<string[] | null> | null = null;
    const changed = () => (files ??= changedFiles(event));

    for (const [path, source] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
        if (taken.has(path)) continue;
        const planned = await planFile(event, path, source, context, changed);
        if (!planned) continue;
        const before = await prisma.runnerEngineRun.count({ where: { repoKey: event.repoKey, workflow: path } });
        const made = await prisma.runnerEngineRun.createManyAndReturn({
            data: [
                {
                    repoKey: event.repoKey,
                    workflow: path,
                    eventKey: event.key,
                    sha: event.sha,
                    event: event.name,
                    ref: event.ref,
                    source,
                    context: JSON.parse(JSON.stringify(context)),
                    number: before + 1,
                    state: planned.refused ? "done" : "queued",
                    result: planned.refused ? "refused" : null,
                    reason: planned.refused,
                    concurrencyGroup: planned.group,
                    finishedAt: planned.refused ? new Date() : null
                }
            ],
            skipDuplicates: true,
            select: { id: true }
        });
        const id = made[0]?.id;
        if (id && planned.group) await takeGroup(event.repoKey, id, planned.group, planned.cancelInProgress);
    }
}

/**
 * Turn what was recorded into runs. Only while GitHub runs nothing of the
 * repository's: until then an event waits, and after a day it is let go.
 */
export async function planEvents(
    repos: ReadonlyArray<{ repoKey: string; level: string }>,
    now = Date.now()
): Promise<void> {
    const down = new Set(repos.filter((repo) => repo.level === "down").map((repo) => repo.repoKey));
    for (const event of await unplanned(repos.map((repo) => repo.repoKey))) {
        const old = now - event.createdAt.getTime() > GIVE_UP_MS;
        if (!old) {
            if (!down.has(event.repoKey)) continue;
            try {
                await planEvent(event);
            } catch (error) {
                console.error("polaris: could not plan an event:", error);
                continue;
            }
        }
        await prisma.runnerEngineEvent.update({ where: { id: event.id }, data: { plannedAt: new Date(now) } });
    }
}
