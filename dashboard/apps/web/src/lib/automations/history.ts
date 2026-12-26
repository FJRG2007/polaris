/**
 * What an automation did and what it was: the runs list (paged), one run with
 * every step, running again, test runs of the draft, and the published
 * versions with restore.
 *
 * Reads follow `mayReadShelf`, writes `mayEditShelf` (through `load`), the
 * checks the screens use to hide what they would refuse. Step data holds other
 * apps' data, so only editors are sent it (design section 12).
 */

import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { RunActor } from "./types";
import { getEpisode, type EpisodeView } from "./alarm-episodes";
import { randomUUID } from "node:crypto";
import { graphProblems, serverNode } from "./node-registry";
import { pinnedCause, resolveTestInput, type TestInput } from "./test-input";
import { advanceRun, loadGraph, startRun } from "./engine";
import { runPageQuerySchema, type RunPageInput, type RunPageQuery } from "./run-query";
import { mayEditShelf, mayReadShelf, type Shelf } from "./runner";
import { AutomationAccessError, checkSecrets, load, shelfWhere } from "./service";
import { appAutomationHistory } from "@/lib/app-extensions/registry";
import type { LegacyRunRow } from "@/lib/app-extensions/types";

const L = core.AUTOMATION_LIMITS;

export interface RunRow {
    readonly id: string;
    readonly automationId: string;
    readonly automationName: string;
    readonly status: string;
    readonly finally: string;
    readonly error: string | null;
    readonly test: boolean;
    /** The trigger's node type; null when its version no longer names it. */
    readonly triggerType: string | null;
    readonly queuedAt: string;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
    readonly canCancel: boolean;
}

export interface RunsPage {
    readonly rows: RunRow[];
    /** Where the next page starts, or null on the last one. */
    readonly next: string | null;
    /** Whether this reader may list test runs. */
    readonly canSeeTests: boolean;
}

/** A page cursor: the last row's queue time and id, so a page never repeats or skips a row. */
export function readCursor(cursor: string | undefined): { at: Date; id: string } | null {
    if (!cursor) return null;
    const [at, id] = cursor.split("|");
    const date = new Date(at ?? "");
    return id && /^[0-9a-f-]{36}$/i.test(id) && !Number.isNaN(date.getTime())
        ? { at: date, id }
        : null;
}

/** The filters as the database reads them, the cursor included. */
export function runWhere(
    shelf: Shelf,
    query: RunPageQuery,
    canEdit: boolean
): Prisma.AutomationRunWhereInput {
    const where: Prisma.AutomationRunWhereInput[] = [];
    // Test runs are opened by editors only (see getRun), so only they list them.
    const mode = canEdit ? query.mode : "live";
    if (mode !== "all") where.push({ test: mode === "test" });
    if (query.automationId) where.push({ automationId: query.automationId });
    if (query.status === "failures")
        where.push({ status: { in: ["failed", "refused", "timedOut"] } });
    else if (query.status === "active")
        where.push({ status: { in: ["queued", "running", "waiting"] } });
    else if (query.status !== "all") where.push({ status: query.status });
    if (query.trigger) where.push({ triggerType: query.trigger });
    if (query.from) where.push({ queuedAt: { gte: new Date(query.from) } });
    if (query.to) where.push({ queuedAt: { lt: new Date(query.to) } });
    if (query.search) {
        const like = { contains: query.search, mode: "insensitive" as const };
        const named = query.searchTriggers.split(",").filter(Boolean);
        where.push({
            OR: [
                { automation: { name: like } },
                { error: like },
                { triggerType: like },
                ...(named.length ? [{ triggerType: { in: named } }] : [])
            ]
        });
    }
    const after = readCursor(query.cursor);
    if (after)
        where.push({
            OR: [{ queuedAt: { lt: after.at } }, { queuedAt: after.at, id: { lt: after.id } }]
        });
    return { automation: shelfWhere(shelf), AND: where };
}

/** What a read is checked against: a scoped account reads only the one automation it was given. */
function gateOf(actor: RunActor, shelf: Shelf, automationId: string): Shelf {
    return actor.scoped && automationId ? ({ ...shelf, id: automationId } as Shelf) : shelf;
}

/** Runs on a shelf, newest first, one page at a time. */
export async function listRuns(
    actor: RunActor,
    shelf: Shelf,
    input: RunPageInput = {}
): Promise<RunsPage> {
    const query = runPageQuerySchema.parse(input);
    const gate = gateOf(actor, shelf, query.automationId);
    if (!(await mayReadShelf(actor, gate))) return { rows: [], next: null, canSeeTests: false };
    const canEdit = await mayEditShelf(actor, gate);
    const size = L.runsPage;
    const rows = await prisma.automationRun.findMany({
        where: runWhere(shelf, query, canEdit),
        orderBy: [{ queuedAt: "desc" }, { id: "desc" }],
        take: size + 1,
        select: {
            id: true,
            automationId: true,
            status: true,
            finally: true,
            error: true,
            test: true,
            triggerType: true,
            queuedAt: true,
            startedAt: true,
            finishedAt: true,
            automation: { select: { name: true } }
        }
    });
    const shown = rows.slice(0, size);
    const last = shown.at(-1);
    return {
        canSeeTests: canEdit,
        next: rows.length > size && last ? `${last.queuedAt.toISOString()}|${last.id}` : null,
        rows: shown.map((row) => ({
            id: row.id,
            automationId: row.automationId,
            automationName: row.automation.name,
            status: row.status,
            finally: row.finally,
            error: row.error,
            test: row.test,
            triggerType: row.triggerType,
            queuedAt: row.queuedAt.toISOString(),
            startedAt: row.startedAt?.toISOString() ?? null,
            finishedAt: row.finishedAt?.toISOString() ?? null,
            canCancel: canEdit && !core.runFinished(row.status)
        }))
    };
}

export interface RunAutomationOption {
    readonly id: string;
    readonly name: string;
}

const PICKER_PAGE = 30;

/** The automation filter's options: searched and paged by the server, or one looked up by id. */
export async function runAutomations(
    actor: RunActor,
    shelf: Shelf,
    ask: { search?: string; cursor?: string; id?: string }
): Promise<{ items: RunAutomationOption[]; next: string | null }> {
    if (!(await mayReadShelf(actor, gateOf(actor, shelf, ask.id ?? ""))))
        return { items: [], next: null };
    const rows = await prisma.automation.findMany({
        where: {
            ...shelfWhere(shelf),
            ...(ask.id ? { id: ask.id } : {}),
            ...(ask.search ? { name: { contains: ask.search, mode: "insensitive" as const } } : {})
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...(ask.cursor ? { cursor: { id: ask.cursor }, skip: 1 } : {}),
        take: PICKER_PAGE + 1,
        select: { id: true, name: true }
    });
    const items = rows.slice(0, PICKER_PAGE);
    return { items, next: rows.length > PICKER_PAGE ? (items.at(-1)?.id ?? null) : null };
}

export interface StepView {
    readonly id: string;
    readonly nodeId: string;
    readonly iteration: string;
    readonly attempt: number;
    readonly status: string;
    readonly port: string | null;
    readonly error: string | null;
    /** Null for a reader who may not edit the automation. */
    readonly input: unknown;
    readonly output: unknown;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
}

export interface RunDetail {
    readonly id: string;
    readonly automationId: string;
    readonly automationName: string;
    readonly status: string;
    readonly finally: string;
    readonly error: string | null;
    readonly test: boolean;
    /** Null for a test run, whose snapshot is not in the history. */
    readonly versionNumber: number | null;
    readonly triggerNodeId: string;
    readonly queuedAt: string;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
    readonly graph: core.AutomationGraph | null;
    readonly steps: StepView[];
    readonly canSeeData: boolean;
    readonly canCancel: boolean;
    /** Whether "Run again" can start: an editor, a live run, an automation switched on. */
    readonly canRerun: boolean;
    /** The alarm a threshold trigger's crossing started this run for, as it stands now. */
    readonly episode: EpisodeView | null;
}

/**
 * What an automation an app moved here ran before the move, read-only and from
 * the app's own tables: the newest few, and none once the app is away.
 */
export async function listLegacyRuns(
    actor: RunActor,
    shelf: Shelf,
    automationId: string
): Promise<LegacyRunRow[]> {
    const gate = actor.scoped ? { ...shelf, id: automationId } : shelf;
    if (!(await mayReadShelf(actor, gate))) return [];
    const row = await prisma.automation.findFirst({
        where: { id: automationId, ...shelfWhere(shelf) },
        select: { origin: true, legacyRef: true }
    });
    if (!row?.legacyRef || !row.origin) return [];
    return appAutomationHistory(row.origin, row.legacyRef).catch((caught) => {
        console.error("polaris: an app's run history could not be read:", caught);
        return [];
    });
}

/** One run with every step, for the run view and the canvas. */
export async function getRun(actor: RunActor, runId: string): Promise<RunDetail> {
    const run = await prisma.automationRun.findUnique({
        where: { id: runId },
        select: {
            id: true,
            automationId: true,
            versionId: true,
            status: true,
            finally: true,
            error: true,
            test: true,
            triggerNodeId: true,
            queuedAt: true,
            startedAt: true,
            finishedAt: true,
            cause: true
        }
    });
    if (!run) throw new AutomationAccessError("notFound");
    const row = await load(actor, run.automationId, false);
    const canEdit = await mayEditShelf(actor, row);
    // A test run of the draft is the editor's business only.
    if (run.test && !canEdit) throw new AutomationAccessError("notFound");
    const [steps, version, graph] = await Promise.all([
        prisma.automationStep.findMany({
            where: { runId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: L.stepsPerRun + 10,
            select: {
                id: true,
                nodeId: true,
                iteration: true,
                attempt: true,
                status: true,
                port: true,
                error: true,
                input: canEdit,
                output: canEdit,
                startedAt: true,
                finishedAt: true
            }
        }),
        prisma.automationVersion.findUnique({
            where: { id: run.versionId },
            select: { number: true }
        }),
        loadGraph(run.versionId)
    ]);
    const episode = canEdit ? await getEpisode(run.automationId, episodeIdOf(run.cause)) : null;
    return {
        id: run.id,
        automationId: run.automationId,
        automationName: row.name,
        status: run.status,
        finally: run.finally,
        error: run.error,
        test: run.test,
        versionNumber: version && version.number > 0 ? version.number : null,
        triggerNodeId: run.triggerNodeId,
        queuedAt: run.queuedAt.toISOString(),
        startedAt: run.startedAt?.toISOString() ?? null,
        finishedAt: run.finishedAt?.toISOString() ?? null,
        graph,
        canSeeData: canEdit,
        canCancel: canEdit && !core.runFinished(run.status),
        canRerun: canEdit && !run.test && row.enabled && row.publishedVersionId !== null,
        episode,
        steps: steps.map((step) => {
            const data = step as { input?: unknown; output?: unknown };
            return {
                id: step.id,
                nodeId: step.nodeId,
                iteration: step.iteration,
                attempt: step.attempt,
                status: step.status,
                port: step.port,
                error: step.error,
                input: canEdit ? (data.input ?? null) : null,
                output: canEdit ? (data.output ?? null) : null,
                startedAt: step.startedAt?.toISOString() ?? null,
                finishedAt: step.finishedAt?.toISOString() ?? null
            };
        })
    };
}

/** The episode a threshold crossing named on the run, when it did. */
export function episodeIdOf(cause: unknown): string | null {
    const value = (cause as { kind?: unknown; episodeId?: unknown } | null) ?? null;
    if (value?.kind !== "threshold" || typeof value.episodeId !== "string") return null;
    return /^[0-9a-f-]{36}$/i.test(value.episodeId) ? value.episodeId : null;
}

function kick(runId: string): void {
    void advanceRun(runId).catch((caught) =>
        console.error("polaris: an automation run failed to step:", caught)
    );
}

/**
 * Run a live run again with the trigger data it had, on the version it ran
 * ("same") or on the one live now ("published"). It is a new run, admitted by
 * the automation's mode and rate limit like any other.
 */
export async function rerun(
    actor: RunActor,
    runId: string,
    which: "same" | "published"
): Promise<string> {
    const run = await prisma.automationRun.findUnique({
        where: { id: runId },
        select: {
            automationId: true,
            versionId: true,
            triggerNodeId: true,
            cause: true,
            test: true
        }
    });
    if (!run || run.test) throw new AutomationAccessError("notFound");
    const row = await load(actor, run.automationId, true);
    if (!row.enabled || !row.publishedVersionId) throw new AutomationAccessError("notPublished");
    const versionId = which === "same" ? run.versionId : row.publishedVersionId;
    const graph = await loadGraph(versionId);
    if (!graph?.nodes.some((node) => node.id === run.triggerNodeId))
        throw new AutomationAccessError("triggerGone");
    const started = await startRun({
        automationId: run.automationId,
        versionId,
        triggerNodeId: run.triggerNodeId,
        firingKey: `rerun:${randomUUID()}`,
        cause: { ...((run.cause ?? {}) as Record<string, unknown>), at: new Date().toISOString() },
        depth: 0
    });
    if (!started) throw new AutomationAccessError("notFound");
    if (started.status === "running") kick(started.id);
    return started.id;
}

export { pinnedCause };

export interface TestInputView extends TestInput {
    readonly triggerNodeId: string;
}

/** What "Run test" would start `triggerNodeId` (or the first trigger) with, for the editor to show and change. */
export async function testInputFor(
    actor: RunActor,
    id: string,
    triggerNodeId?: string
): Promise<TestInputView> {
    const row = await load(actor, id, true);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    const triggers = core.triggerNodes(parsed.data);
    const trigger = triggerNodeId
        ? triggers.find((node) => node.id === triggerNodeId)
        : triggers[0];
    if (!trigger) throw new AutomationAccessError("noTrigger");
    const [last, declared] = await Promise.all([
        prisma.automationRun.findFirst({
            where: { automationId: id, test: false, triggerNodeId: trigger.id },
            orderBy: { queuedAt: "desc" },
            select: { cause: true }
        }),
        serverNode(trigger.type).catch(() => null)
    ]);
    const sample = declared?.sample;
    const input = resolveTestInput({
        pinned: trigger.pinned,
        lastFiring: last?.cause,
        sample: typeof sample === "function" ? sample(trigger.config) : sample
    });
    return { ...input, triggerNodeId: trigger.id };
}

/**
 * Test the saved draft: a run marked as a test, from `triggerNodeId` (or the
 * first trigger) with that trigger's pinned sample as its data, using every
 * other pinned sample instead of running that node. Nodes without a pin really
 * run; the editor says so on the button.
 */
export async function startTestRun(
    actor: RunActor,
    id: string,
    triggerNodeId?: string,
    /** What the trigger gave, such as the request "Send test" made; its pin otherwise. */
    given?: Record<string, unknown>
): Promise<{ runId: string } | { problems: core.GraphProblem[] }> {
    const row = await load(actor, id, true);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    const problems = await graphProblems(parsed.data, { forPublish: true });
    if (problems.length > 0) return { problems };
    await checkSecrets(row, parsed.data);
    const triggers = core.triggerNodes(parsed.data);
    const trigger = triggerNodeId
        ? triggers.find((node) => node.id === triggerNodeId)
        : triggers[0];
    if (!trigger) throw new AutomationAccessError("noTrigger");
    const cause = given
        ? given
        : trigger.pinned !== undefined
          ? pinnedCause(trigger.pinned)
          : { kind: "test", by: actor.id };
    return { runId: await startSnapshot(actor, id, parsed.data, trigger.id, cause) };
}

/** What each node gave in the newest test run of the draft: the data "Run from here" stands in with. */
async function lastTestOutputs(automationId: string): Promise<Record<string, unknown>> {
    const last = await prisma.automationRun.findFirst({
        where: { automationId, test: true },
        orderBy: { queuedAt: "desc" },
        select: { id: true }
    });
    if (!last) return {};
    const steps = await prisma.automationStep.findMany({
        where: { runId: last.id, status: "ok", port: { not: null } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: L.stepsPerRun,
        select: { nodeId: true, output: true }
    });
    const out: Record<string, unknown> = {};
    for (const step of steps)
        if (step.output !== null && step.output !== undefined) out[step.nodeId] = step.output;
    return out;
}

export type PartialRunAnswer =
    | { runId: string }
    | { problems: core.GraphProblem[] }
    | { refusal: core.PartialRunRefusal; nodes: readonly string[] };

/**
 * "Run from here": a test run of the saved draft that really runs `nodeId` and
 * what follows it, with every step before it standing in with its pinned sample
 * or its output in the last test run (`core.partialRunGraph`). A trigger runs
 * an ordinary test from it.
 */
export async function startPartialRun(
    actor: RunActor,
    id: string,
    nodeId: string
): Promise<PartialRunAnswer> {
    const row = await load(actor, id, true);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    const node = parsed.data.nodes.find((entry) => entry.id === nodeId);
    if (!node) throw new AutomationAccessError("notFound");
    if (core.nodeRole(node.type) === "trigger") return startTestRun(actor, id, nodeId);
    const partial = core.partialRunGraph(parsed.data, nodeId, await lastTestOutputs(id));
    if ("refusal" in partial) return partial;
    const problems = await graphProblems(partial.graph, { forPublish: true });
    if (problems.length > 0) return { problems };
    await checkSecrets(row, partial.graph);
    return {
        runId: await startSnapshot(
            actor,
            id,
            partial.graph,
            partial.triggerId,
            pinnedCause(partial.cause)
        )
    };
}

/** Store `graph` as a test snapshot and start a test run of it from `triggerId`. */
async function startSnapshot(
    actor: RunActor,
    id: string,
    graph: core.AutomationGraph,
    triggerId: string,
    cause: Record<string, unknown>
): Promise<string> {
    // The snapshot a test runs is an immutable version too, numbered below zero
    // so the history (1, 2, ...) and the next publish never see it.
    let versionId: string | null = null;
    for (let attempt = 0; attempt < 3 && !versionId; attempt++) {
        const lowest = await prisma.automationVersion.findFirst({
            where: { automationId: id, number: { lt: 0 } },
            orderBy: { number: "asc" },
            select: { number: true }
        });
        try {
            const created = await prisma.automationVersion.create({
                data: {
                    automationId: id,
                    number: (lowest?.number ?? 0) - 1,
                    graph: graph as object,
                    savedById: actor.id
                },
                select: { id: true }
            });
            versionId = created.id;
        } catch (caught) {
            if ((caught as { code?: string } | null)?.code !== "P2002") throw caught;
        }
    }
    if (!versionId) throw new AutomationAccessError("invalid");
    const started = await startRun({
        automationId: id,
        versionId,
        triggerNodeId: triggerId,
        firingKey: `test:${randomUUID()}`,
        // A draft that was never published has nobody to run as yet: a test
        // acts as the person who started it, who may edit it.
        cause: { ...cause, id: triggerId, at: new Date().toISOString(), testBy: actor.id },
        depth: 0,
        test: true
    });
    if (!started) throw new AutomationAccessError("notFound");
    await pruneTestRuns(id);
    kick(started.id);
    return started.id;
}

/** Keep the newest test runs and the snapshots they ran, nothing older. Bounded. */
async function pruneTestRuns(automationId: string): Promise<void> {
    const old = await prisma.automationRun.findMany({
        where: { automationId, test: true },
        orderBy: [{ queuedAt: "desc" }, { id: "desc" }],
        skip: L.keepTestRuns,
        take: 50,
        select: { id: true }
    });
    if (old.length > 0)
        await prisma.automationRun.deleteMany({ where: { id: { in: old.map((run) => run.id) } } });
    const kept = await prisma.automationRun.findMany({
        where: { automationId, test: true },
        take: L.keepTestRuns + 50,
        select: { versionId: true }
    });
    await prisma.automationVersion.deleteMany({
        where: { automationId, number: { lt: 0 }, id: { notIn: kept.map((run) => run.versionId) } }
    });
}

export interface VersionRow {
    readonly id: string;
    readonly number: number;
    readonly name: string | null;
    readonly createdAt: string;
    readonly savedBy: string | null;
    readonly live: boolean;
}

/** Published versions, newest first. Every one is kept; the list shows the newest. */
export async function listVersions(actor: RunActor, id: string): Promise<VersionRow[]> {
    const row = await load(actor, id, false);
    const versions = await prisma.automationVersion.findMany({
        where: { automationId: id, number: { gt: 0 } },
        orderBy: { number: "desc" },
        take: L.versionsListed,
        select: { id: true, number: true, name: true, createdAt: true, savedById: true }
    });
    const people = [
        ...new Set(
            versions
                .map((version) => version.savedById)
                .filter((value): value is string => Boolean(value))
        )
    ];
    const names = people.length
        ? await prisma.user.findMany({
              where: { id: { in: people } },
              select: { id: true, name: true },
              take: people.length
          })
        : [];
    const byId = new Map(names.map((person) => [person.id, person.name]));
    return versions.map((version) => ({
        id: version.id,
        number: version.number,
        name: version.name,
        createdAt: version.createdAt.toISOString(),
        savedBy: version.savedById ? (byId.get(version.savedById) ?? null) : null,
        live: version.id === row.publishedVersionId
    }));
}

/** Put a published version back into the draft. The live version stays as it is until the next publish. */
export async function restoreVersion(
    actor: RunActor,
    id: string,
    versionId: string
): Promise<core.AutomationGraph> {
    await load(actor, id, true);
    const version = await prisma.automationVersion.findUnique({
        where: { id: versionId },
        select: { automationId: true, number: true, graph: true }
    });
    if (!version || version.automationId !== id || version.number <= 0)
        throw new AutomationAccessError("notFound");
    const parsed = core.automationGraphSchema.safeParse(version.graph);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    await prisma.automation.update({
        where: { id },
        data: { draft: parsed.data as object, draftUpdatedAt: new Date() }
    });
    return parsed.data;
}

/**
 * "Open in editor with this data": the trigger data a run started with, pinned
 * on that trigger in the draft, so the next test starts from it. The draft is
 * otherwise as it was. Refused when the trigger is no longer in the draft or
 * the data is too large to pin.
 */
export async function pinRunData(
    actor: RunActor,
    runId: string
): Promise<{ automationId: string; triggerNodeId: string }> {
    const run = await prisma.automationRun.findUnique({
        where: { id: runId },
        select: { automationId: true, triggerNodeId: true, cause: true }
    });
    if (!run) throw new AutomationAccessError("notFound");
    const row = await load(actor, run.automationId, true);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    const trigger = parsed.data.nodes.find((node) => node.id === run.triggerNodeId);
    if (!trigger || core.nodeRole(trigger.type) !== "trigger")
        throw new AutomationAccessError("triggerGone");
    const { id: _id, at: _at, ...data } = (run.cause ?? {}) as Record<string, unknown>;
    if (core.byteLength(JSON.stringify(data)) > L.pinBytes)
        throw new AutomationAccessError("tooLarge");
    const draft = {
        ...parsed.data,
        nodes: parsed.data.nodes.map((node) =>
            node.id === trigger.id ? { ...node, pinned: data } : node
        )
    };
    await prisma.automation.update({
        where: { id: run.automationId },
        data: { draft: draft as object, draftUpdatedAt: new Date() }
    });
    return { automationId: run.automationId, triggerNodeId: trigger.id };
}

/** Give a published version a name, or take it away (null). Editors only. */
export async function renameVersion(
    actor: RunActor,
    id: string,
    versionId: string,
    name: string | null
): Promise<void> {
    await load(actor, id, true);
    const version = await prisma.automationVersion.findUnique({
        where: { id: versionId },
        select: { automationId: true, number: true }
    });
    if (!version || version.automationId !== id || version.number <= 0)
        throw new AutomationAccessError("notFound");
    await prisma.automationVersion.update({ where: { id: versionId }, data: { name } });
}

export interface ComparedNode {
    readonly id: string;
    readonly type: string;
    readonly alias: string | null;
}

export interface VersionComparison {
    readonly added: readonly ComparedNode[];
    readonly removed: readonly ComparedNode[];
    readonly changed: readonly ComparedNode[];
    readonly rewired: boolean;
}

/** What changed from a published version to another one, or to the draft (`against` "draft"). */
export async function compareVersions(
    actor: RunActor,
    id: string,
    versionId: string,
    against: string
): Promise<VersionComparison> {
    const row = await load(actor, id, false);
    const ids = against === "draft" ? [versionId] : [versionId, against];
    const versions = await prisma.automationVersion.findMany({
        where: { id: { in: ids }, automationId: id, number: { gt: 0 } },
        take: 2,
        select: { id: true, graph: true }
    });
    const read = (value: unknown) => {
        const parsed = core.automationGraphSchema.safeParse(value);
        if (!parsed.success) throw new AutomationAccessError("invalid");
        return parsed.data;
    };
    const base = versions.find((version) => version.id === versionId);
    const next =
        against === "draft"
            ? { graph: row.draft }
            : versions.find((version) => version.id === against);
    if (!base || !next) throw new AutomationAccessError("notFound");
    const from = read(base.graph);
    const to = read(next.graph);
    const diff = core.compareGraphs(from, to);
    const describe =
        (graph: core.AutomationGraph) =>
        (nodeId: string): ComparedNode => {
            const node = graph.nodes.find((entry) => entry.id === nodeId)!;
            return { id: node.id, type: node.type, alias: node.alias ?? null };
        };
    return {
        added: diff.added.map(describe(to)),
        removed: diff.removed.map(describe(from)),
        changed: diff.changed.map(describe(to)),
        rewired: diff.rewired
    };
}
