/**
 * Telemetry as tools an assistant can call: the errors a program reported, the
 * traces behind them, the numbers it counts, and moving an error along once it is dealt with.
 *
 * The same services and the same reach as the Telemetry screens: a project is
 * readable by its owner, an administrator and whoever it was shared with, and an
 * error is moved only by an owner or somebody it was shared with to edit. A key
 * held to one deploy project is refused, because the projects here are not cut
 * along that line.
 *
 * What a program reports is written by whoever ran it, so the parts of it a model
 * reads are fenced as content. Who hit an error and from which address are left out:
 * neither helps to fix it.
 */

import { z } from "zod";
import { fenced } from "../fenced";
import * as core from "@polaris/core";
import { layOut } from "@/lib/telemetry/traces";
import * as query from "@/lib/telemetry/issue-query";
import * as traces from "@/lib/telemetry/trace-store";
import * as metrics from "@/lib/telemetry/metric-store";
import * as charts from "@/lib/telemetry/metric-charts";
import { formatMeasure } from "@/lib/telemetry/metric-measures";
import { memberOrgIds } from "@/lib/orgs/org-service";
import { grantedSubjects } from "@/lib/access/grants";
import * as report from "@/lib/telemetry/report-service";
import * as projects from "@/lib/telemetry/project-service";
import * as workflow from "@/lib/telemetry/workflow-service";
import { McpRefusal, defineMcpTool, type McpCaller, type McpTool } from "../protocol";

interface Reach {
    readonly actor: projects.TelemetryActor;
    readonly lent: ReadonlySet<string>;
    readonly editable: ReadonlySet<string>;
}

async function reachOf(caller: McpCaller): Promise<Reach> {
    if (caller.projectId)
        throw new McpRefusal(
            "This key is held to one deploy project; Telemetry is read with a key of the account."
        );
    const held = await grantedSubjects(caller.userId, "telemetry.project");
    return {
        actor: { id: caller.userId, isAdmin: caller.isAdmin },
        lent: new Set(held.keys()),
        editable: new Set([...held].filter(([, level]) => level === "edit").map(([id]) => id))
    };
}

/** Every project the account reads, on its own shelf and on each organization's:
 *  an assistant has no shelf open. */
async function projectsOf(reach: Reach): Promise<projects.ProjectSummary[]> {
    const shelves = [null, ...(await memberOrgIds(reach.actor.id))];
    const found = await Promise.all(
        shelves.map((orgId) =>
            projects.listProjects(reach.actor, orgId, reach.lent, reach.editable)
        )
    );
    return [...new Map(found.flat().map((project) => [project.id, project])).values()];
}

async function projectNamed(reach: Reach, wanted: string): Promise<projects.ProjectSummary> {
    const all = await projectsOf(reach);
    const exact = all.find((project) => project.id === wanted || project.slug === wanted);
    if (exact) return exact;
    const pick = core.pickByName(all, wanted, (project) => project.name);
    if (pick.kind === "one") return pick.item;
    throw new McpRefusal(
        core.missedNameText(pick, wanted, "project", (one) => `${one.name} [${one.id}]`)
    );
}

/** The issue an id names, once its project has let this account in. */
async function issueOf(reach: Reach, id: string, allowed: ReadonlySet<string>) {
    const [issue] = await workflow.issuesByIds([id]);
    const gone = new McpRefusal("There is no error with that id in a project you can reach.");
    if (!issue) throw gone;
    try {
        await projects.requireProject(reach.actor, issue.projectId, allowed);
    } catch (caught) {
        if (caught instanceof projects.TelemetryAccessError) throw gone;
        throw caught;
    }
    return issue;
}

const projectField = z.string().trim().min(1).max(200);

const projectsInput = z.object({});

const projectsTool: McpTool<z.infer<typeof projectsInput>> = {
    name: "telemetry_projects",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List Telemetry projects",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "The projects that report their errors to Telemetry, with how many errors are open in each and when the last one arrived.",
    input: projectsInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(_input, caller) {
        const rows = (await projectsOf(await reachOf(caller))).map((project) => ({
            id: project.id,
            name: project.name,
            platform: project.platform,
            openIssues: project.openIssues,
            lastSeen: project.lastSeen,
            canChange: project.access !== "view"
        }));
        const lines = rows.map((row) => {
            const last = row.lastSeen ? `, last ${row.lastSeen}` : "";
            return `${row.name}: ${row.openIssues} open${last}${row.canChange ? "" : " (read only)"}  [${row.id}]`;
        });
        return {
            text: lines.join("\n") || "No project reports to Telemetry yet.",
            structured: { projects: rows }
        };
    }
};

const issuesInput = z.object({
    project: projectField
        .optional()
        .describe("The project's name or id. Left out, every project you can read."),
    query: z
        .string()
        .max(500)
        .default(query.DEFAULT_QUERY)
        .describe(
            "What to look for: words from the error, and filters such as is:unresolved, is:resolved, level:error, release:1.2.0, environment:production. Empty is everything."
        ),
    sort: z
        .enum(query.ISSUE_SORTS)
        .default("lastSeen")
        .describe("lastSeen, firstSeen, events (most repeated) or users (most people hit)."),
    cursor: z.string().max(200).optional().describe("From the previous page.")
});

const issuesTool: McpTool<z.infer<typeof issuesInput>> = {
    name: "telemetry_issues",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Search reported errors",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Errors reported by your programs, grouped by cause: what failed, where, how often, how many people hit it and in which release. Open ones by default, newest first. Open one with telemetry_issue.",
    input: issuesInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const reach = await reachOf(caller);
        const chosen = input.project
            ? [await projectNamed(reach, input.project)]
            : await projectsOf(reach);
        const search = query.issueSearchSchema.safeParse({
            query: input.query,
            sort: input.sort,
            cursor: input.cursor
        });
        if (!search.success) throw new McpRefusal("That cursor is not one of these pages.");
        const page = await workflow.searchIssues({
            projects: chosen,
            query: query.parseIssueQuery(search.data.query),
            sort: search.data.sort,
            cursor: search.data.cursor,
            viewerId: caller.userId
        });
        const issues = page.items.map((issue) => ({
            id: issue.id,
            project: issue.projectName,
            title: issue.title,
            culprit: issue.culprit,
            level: issue.level,
            status: issue.status,
            timesSeen: issue.timesSeen,
            people: issue.userCount,
            firstSeen: issue.firstSeen,
            lastSeen: issue.lastSeen,
            release: issue.lastRelease
        }));
        if (issues.length === 0)
            return { text: "No errors match.", structured: { issues, next: null } };
        const lines = issues.map((issue) => {
            const where = issue.culprit ? ` (${issue.culprit})` : "";
            const release = issue.release ? `, release ${issue.release}` : "";
            return `[${issue.id}] ${issue.project} - ${issue.title}${where}: ${issue.status}, ${issue.level}, ${issue.timesSeen} times, ${issue.people} people, last ${issue.lastSeen}${release}`;
        });
        return {
            text: `${fenced(lines.join("\n"), "What the programs reported.")}${page.next ? `\nMore: cursor ${page.next}` : ""}`,
            structured: { issues, next: page.next }
        };
    }
};

/** Frames and breadcrumbs carried for one error: the part that says what happened. */
const FRAMES = 20;
const CRUMBS = 15;

/** An address without its query, which is where a link carries its token. */
function withoutQuery(url: string): string {
    return url.split(/[?#]/, 1)[0] ?? "";
}

function frameText(frame: core.StackFrame): string {
    const line = frame.line === null ? "" : `:${frame.line}`;
    const at = `  ${frame.inApp ? "*" : " "} ${frame.function} ${frame.file}${line}`;
    return frame.inApp && frame.context ? `${at}\n        ${frame.context.trim()}` : at;
}

/** The latest occurrence as a model reads it. */
function occurrence(event: report.EventDetail): string[] {
    const own = event.frames.filter((frame) => frame.inApp);
    const frames = (event.frames.length > FRAMES && own.length ? own : event.frames).slice(-FRAMES);
    const crumbs = event.breadcrumbs.slice(-CRUMBS);
    return [
        `Message: ${event.message}`,
        event.url ? `Request: ${event.method ?? "GET"} ${withoutQuery(event.url)}` : "",
        event.transaction ? `During: ${event.transaction}` : "",
        frames.length ? `Stack:\n${frames.map(frameText).join("\n")}` : "",
        crumbs.length
            ? `Just before:\n${crumbs.map((crumb) => `  ${crumb.at ?? ""} ${crumb.category}: ${crumb.message}`).join("\n")}`
            : ""
    ];
}

const issueInput = z.object({
    issue: z.string().uuid().describe("The error's id, as telemetry_issues returned it.")
});

const issueTool: McpTool<z.infer<typeof issueInput>> = {
    name: "telemetry_issue",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read a reported error",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "One reported error in full: how often and since when, in which releases and environments, and its latest occurrence with the stack trace (your own code marked with *), the request and what happened just before.",
    input: issueInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const reach = await reachOf(caller);
        const { projectId } = await issueOf(reach, input.issue, reach.lent);
        const issue = await report.getIssue(projectId, input.issue);
        if (!issue) throw new McpRefusal("That error was deleted.");
        const reported = [
            `${issue.title}${issue.culprit ? ` in ${issue.culprit}` : ""}`,
            `Releases: ${issue.releases.join(", ") || "not said"}. Environments: ${issue.environments.join(", ") || "not said"}.`,
            ...(issue.latest ? occurrence(issue.latest) : [])
        ];
        return {
            text: [
                `[${issue.id}] ${issue.status}, ${issue.level}, ${issue.timesSeen} times, ${issue.userCount} people. First ${issue.firstSeen}, last ${issue.lastSeen}.`,
                fenced(reported.filter(Boolean).join("\n"), "What the program reported."),
                issue.latest?.unmapped
                    ? "The stack points at built files: no source map was uploaded for this release."
                    : ""
            ]
                .filter(Boolean)
                .join("\n"),
            structured: {
                id: issue.id,
                projectId,
                status: issue.status,
                level: issue.level,
                timesSeen: issue.timesSeen,
                people: issue.userCount,
                firstSeen: issue.firstSeen,
                lastSeen: issue.lastSeen,
                releases: issue.releases,
                environments: issue.environments
            }
        };
    }
};

const statusInput = z.object({
    issue: z.string().uuid().describe("The error's id, as telemetry_issues returned it."),
    status: z
        .enum(core.TELEMETRY_STATUSES)
        .describe("resolved, ignored, or unresolved to open it again.")
});

const statusTool: McpTool<z.infer<typeof statusInput>> = {
    name: "telemetry_issue_status",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Resolve, ignore or reopen an error",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Mark a reported error as resolved or ignored, or open it again. A resolved error opens again by itself when it happens in a later release. It does not fix or delete anything.",
    input: statusInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: false,
    destructive: false,
    idempotent: true,
    async run(input, caller) {
        const reach = await reachOf(caller);
        const issue = await issueOf(reach, input.issue, reach.editable);
        await workflow.setStatusMany([issue], input.status, caller.userId);
        return {
            text: `The error is now ${input.status}.`,
            structured: { id: issue.id, status: input.status }
        };
    }
};

const tracesInput = z.object({
    project: projectField.describe("The project's name or id."),
    query: z
        .string()
        .trim()
        .max(200)
        .default("")
        .describe("Part of a request's or a service's name."),
    failed: z.boolean().default(false).describe("Only the ones where something failed."),
    sort: z.enum(["recent", "slowest"]).default("recent")
});

const tracesTool: McpTool<z.infer<typeof tracesInput>> = {
    name: "telemetry_traces",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Search traces",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Requests traced through a project's services, with how long each took and whether something in it failed. Use slowest to find what to speed up; open one with telemetry_trace.",
    input: tracesInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const project = await projectNamed(await reachOf(caller), input.project);
        const { items } = await traces.listTraces({
            projectId: project.id,
            query: input.query,
            failed: input.failed,
            sort: input.sort,
            cursor: null
        });
        if (items.length === 0) return { text: "No traces match.", structured: { traces: [] } };
        const lines = items.map((row) => {
            const failed = row.errorCount ? `, ${row.errorCount} failed` : "";
            return `[${row.traceId}] ${row.service}: ${row.name} - ${Math.round(row.durationMs)} ms, ${row.spanCount} steps${failed}, ${row.startedAt}`;
        });
        return {
            text: fenced(lines.join("\n"), "What the services reported."),
            structured: { traces: items }
        };
    }
};

/** Steps of a trace written out; a longer one keeps its slowest. */
const STEPS = 80;

const traceInput = z.object({
    project: projectField.describe("The project's name or id."),
    trace: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[0-9a-f]{32}$/)
        .describe("The trace's id, as telemetry_traces returned it.")
});

const traceTool: McpTool<z.infer<typeof traceInput>> = {
    name: "telemetry_trace",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read a trace",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "One traced request step by step: what called what, when each step started, how long it took and which failed.",
    input: traceInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const project = await projectNamed(await reachOf(caller), input.project);
        const trace = await traces.readTrace(project.id, input.trace);
        if (!trace) throw new McpRefusal("There is no such trace in that project.");
        const rows = layOut(trace.spans);
        const slowest = new Set(
            [...rows].sort((a, b) => b.durationMs - a.durationMs).slice(0, STEPS)
        );
        const steps = rows
            .filter((row) => slowest.has(row))
            .map((row) => {
                const indent = "  ".repeat(Math.min(row.depth, 12));
                return `${indent}+${Math.round(row.offsetMs)} ms ${row.service}: ${row.name} - ${Math.round(row.durationMs)} ms${row.failed ? " FAILED" : ""}`;
            });
        const reported = [
            `${trace.service}: ${trace.name} - ${Math.round(trace.durationMs)} ms, ${trace.startedAt}`,
            ...steps,
            ...trace.events.map((event) => `Error reported: ${event.message}`)
        ];
        const cut =
            steps.length < rows.length ? `\nThe ${steps.length} slowest of ${rows.length} steps.` : "";
        return {
            text: `${fenced(reported.join("\n"), "What the services reported.")}${cut}`,
            structured: {
                traceId: trace.traceId,
                durationMs: trace.durationMs,
                steps: trace.spanCount,
                failed: trace.errorCount
            }
        };
    }
};

const metricsInput = z.object({
    project: projectField.describe("The project's name or id."),
    query: z.string().trim().max(200).default("").describe("Part of a metric's name.")
});

const metricsTool: McpTool<z.infer<typeof metricsInput>> = {
    name: "telemetry_metrics",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List an application's metrics",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "The metrics a project's services send of their own: queue sizes, orders, request times. Read one with telemetry_metric.",
    input: metricsInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const project = await projectNamed(await reachOf(caller), input.project);
        const { items, next } = await metrics.listMetrics({
            projectId: project.id,
            query: input.query,
            cursor: null
        });
        if (items.length === 0) return { text: "No metrics match.", structured: { metrics: [] } };
        const lines = items.map((row) => {
            const unit = row.unit ? `, in ${row.unit}` : "";
            return `${row.name} (${row.kind}${unit})${row.description ? `: ${row.description}` : ""}`;
        });
        const more = next ? "\nThere are more: search by name." : "";
        return {
            text: `${fenced(lines.join("\n"), "What the services reported.")}${more}`,
            structured: { metrics: items }
        };
    }
};

const metricInput = z.object({
    project: projectField.describe("The project's name or id."),
    metric: z.string().trim().min(1).max(200).describe("Its name, as telemetry_metrics returned it."),
    measure: charts.chartQuerySchema.shape.measure.describe(
        "gauge: avg, max, min, sum. sum: rate, total. histogram: p95, p50, p99, avg, rate, total. Left out, the first of its kind."
    ),
    by: charts.chartQuerySchema.shape.by.describe("A label to split it by."),
    where: charts.chartQuerySchema.shape.where.describe("Only what carries these label values."),
    range: charts.chartReadSchema.shape.range
});

const metricTool: McpTool<z.infer<typeof metricInput>> = {
    name: "telemetry_metric",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read an application's metric",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "One metric over a period: its figure for the whole of it, its lowest and highest points and the latest one, split and filtered by its labels.",
    input: metricInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const project = await projectNamed(await reachOf(caller), input.project);
        const question = charts.chartQuerySchema.parse(input);
        const to = Date.now();
        const window = { from: to - charts.CHART_RANGES[input.range], to };
        const [metric, drawn, whole] = await Promise.all([
            metrics.readMetric(project.id, input.metric),
            metrics.queryMetric(project.id, question, window),
            metrics.queryMetric(project.id, question, window, true)
        ]);
        if (!metric || !drawn || !whole)
            throw new McpRefusal("There is no such metric in that project.");
        const said = (value: number | null | undefined) =>
            value === null || value === undefined ? "none" : formatMeasure(value, drawn.unit, "en-US");
        const lines = drawn.lines.map((line) => {
            const values = line.points.flatMap((point) => (point.v === null ? [] : [point.v]));
            const all = whole.lines.find((one) => one.label === line.label)?.points[0]?.v;
            const name = question.by ? `${question.by}=${line.label || "(without it)"}` : metric.name;
            if (values.length === 0) return `${name}: nothing in this period`;
            return `${name}: ${said(all)} over ${input.range}, from ${said(Math.min(...values))} to ${said(Math.max(...values))}, latest ${said(values.at(-1))}`;
        });
        const labels = metric.labels.map(({ key, values }) => {
            const more = values.length > 10 ? ", ..." : "";
            return `Label ${key}: ${values.slice(0, 10).join(", ")}${more}`;
        });
        const cut =
            drawn.of > drawn.lines.length ? `\nThe ${drawn.lines.length} largest of ${drawn.of}.` : "";
        const measured = charts.measureFor(metric.kind, input.measure);
        return {
            text: `Measured as ${measured}.\n${fenced([...lines, ...labels].join("\n"), "What the services reported.")}${cut}`,
            structured: { measure: measured, unit: drawn.unit, lines: drawn.lines }
        };
    }
};

export const TELEMETRY_TOOLS: readonly McpTool<never>[] = [
    defineMcpTool(projectsTool),
    defineMcpTool(issuesTool),
    defineMcpTool(issueTool),
    defineMcpTool(statusTool),
    defineMcpTool(tracesTool),
    defineMcpTool(traceTool),
    defineMcpTool(metricsTool),
    defineMcpTool(metricTool)
];
