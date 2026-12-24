/**
 * Polaris reporting its own crashes.
 *
 * The dashboard is the one application on the box that nobody else is watching:
 * a deployed service has an operator who notices it stopped, and Polaris has the
 * operator. So it reports into a project of its own, made on first need, and it
 * does it in process rather than over HTTP - posting to itself would mean a
 * request that fails exactly when the thing being reported is that requests are
 * failing.
 *
 * An exception is turned into the same `CapturedEvent` an SDK would have sent,
 * through the same reader, so a crash in the dashboard groups by the same rule
 * and reads on the same screen as a crash in a deployed application. There is no
 * second shape and no second code path.
 *
 * Nothing here throws. It runs inside exception handlers, where throwing would
 * replace the crash being reported with a crash in the reporting.
 */

import * as os from "node:os";
import { readFileSync } from "node:fs";
import * as core from "@polaris/core";
import { captureEvent } from "./store";
import { buildStamp } from "@/lib/build-stamp";
import { systemProject } from "./project-service";
import { readOsRelease } from "./environment";
import * as phonePerf from "@/lib/phone-perf";

/** How many of the same fault to accept in a row before going quiet for a
 *  while. A dashboard in a crash loop must not spend its remaining capacity
 *  writing down that it is in a crash loop. */
const BURST = 20;
const BURST_WINDOW_MS = 60_000;

let seen = 0;
let windowOpenedAt = 0;

function withinBurst(now: number): boolean {
    if (now - windowOpenedAt > BURST_WINDOW_MS) {
        windowOpenedAt = now;
        seen = 0;
    }
    seen += 1;
    return seen <= BURST;
}

/**
 * A stack, as the reader expects one: innermost last, and the application's own
 * frames marked.
 *
 * "Its own" is decided by the path, because that is all a Node stack carries: a
 * frame inside node_modules or inside Node itself is somebody else's, and every
 * other frame is this build. Getting this wrong costs nothing but a worse
 * culprit line, and getting it right is what makes the grouping stable.
 */
function framesOf(error: Error): core.StackFrame[] {
    const lines = (error.stack ?? "").split("\n").slice(1);
    const frames: core.StackFrame[] = [];
    for (const line of lines) {
        const match = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line.trim());
        if (!match) continue;
        const file = match[2] ?? "";
        frames.push({
            file,
            function: match[1] ?? "<anonymous>",
            line: Number.parseInt(match[3] ?? "0", 10) || null,
            column: Number.parseInt(match[4] ?? "0", 10) || null,
            inApp: !/node_modules|^node:|^internal[\\/]/.test(file),
            context: null,
            // Nothing to read: a Node stack carries a file and a line and not
            // the line itself. What would fill these is a source map, which is
            // the difference between a frame that says `48572.js:1` and one
            // that names a file somebody wrote.
            pre: [],
            post: []
        });
    }
    // A stack is written innermost-first and every client sends it the other way
    // round, so this reverses it rather than teaching the reader two orders.
    return frames.reverse().slice(-40);
}

/** The system as Sentry's Node SDK reports it, read once: it does not change
 *  while the process runs. */
let systemOs: core.ContextGroup["fields"] | null = null;

/**
 * The operating system, named the way a person would: on Linux the
 * distribution from `/etc/os-release` (`Ubuntu` `22.04`) with the kernel beside
 * it as `kernel_version`, which is what Sentry's Node SDK sends - `os.type()`
 * alone is "Linux" on every one of them. Inside a container, which is how
 * Polaris runs, this is the distribution of the container's image rather than
 * of the host underneath it; the kernel is the host's.
 */
function systemFields(): core.ContextGroup["fields"] {
    if (systemOs) return systemOs;
    const kind = os.type();
    const kernel = os.release();
    let fields: { key: string; value: string }[] = [
        {
            key: "name",
            value: kind === "Darwin" ? "macOS" : kind === "Windows_NT" ? "Windows" : kind
        },
        { key: "version", value: kernel }
    ];
    if (kind === "Linux") {
        let release: ReturnType<typeof readOsRelease> = null;
        for (const file of ["/etc/os-release", "/usr/lib/os-release"]) {
            try {
                release = readOsRelease(readFileSync(file, "utf8"));
            } catch {
                release = null;
            }
            if (release) break;
        }
        if (release) {
            fields = [
                { key: "name", value: release.name },
                { key: "version", value: release.version ?? "" },
                { key: "kernel_version", value: kernel },
                { key: "raw_description", value: release.pretty ?? "" }
            ].filter((field) => field.value !== "");
        } else {
            fields = [
                { key: "name", value: kind },
                { key: "kernel_version", value: kernel }
            ];
        }
    }
    systemOs = [...fields, { key: "arch", value: os.arch() }];
    return systemOs;
}

/**
 * Where this is running, in the shape every other reporter sends it.
 *
 * Read fresh each time rather than once at startup: memory is the field that
 * moves, and a crash that happened with 200 MB free is a different crash from
 * the same line with 4 GB free. Everything else is constant and costs nothing
 * to read again.
 *
 * Deliberately the same group names Sentry's own clients use - `runtime`, `os`,
 * `device`, `app` - so Polaris' own events sit in the same screen, under the
 * same headings, as the events from an application that reports here. A project
 * that displayed its own reports differently from everybody else's would be a
 * second thing to learn to read.
 */
function hereContexts(): core.ContextGroup[] {
    const memory = process.memoryUsage?.().rss;
    return [
        {
            name: "runtime",
            fields: [
                { key: "name", value: "node" },
                { key: "version", value: process.version }
            ]
        },
        {
            name: "os",
            fields: systemFields()
        },
        {
            name: "device",
            fields: [
                { key: "processor_count", value: String(os.cpus()?.length ?? 0) },
                { key: "memory_size", value: String(os.totalmem()) },
                { key: "free_memory", value: String(os.freemem()) },
                { key: "boot_time", value: new Date(Date.now() - os.uptime() * 1000).toISOString() }
            ]
        },
        {
            name: "app",
            fields: [
                { key: "app_memory", value: memory === undefined ? "" : String(memory) },
                {
                    key: "app_start_time",
                    value: new Date(Date.now() - process.uptime() * 1000).toISOString()
                },
                { key: "build", value: buildStamp() ?? "" }
            ].filter((field) => field.value !== "")
        }
    ];
}

/** One in this many of Polaris' own requests is timed; a slow one always is. */
const TIMING_SAMPLE = 10;
const TIMING_ALWAYS_MS = 800;

/**
 * Time one of Polaris' own requests into its own project, so the Performance
 * section shows which of its screens' reads are slow. Sampled, and the slow
 * ones always, so a busy dashboard costs a write per ten reads at most. Never
 * throws and is never waited on.
 */
export function measureInternal(name: string, startedAt: number, now: number = Date.now()): void {
    const durationMs = now - startedAt;
    if (durationMs < TIMING_ALWAYS_MS && Math.floor(Math.random() * TIMING_SAMPLE) !== 0) return;
    recordOwnTiming({ name, op: "http.server", method: "GET", durationMs, values: { duration: durationMs }, now });
}

/**
 * One of Polaris' own page loads, as the browser measured it, into its own
 * project. The browser already sampled it (see `components/page-timing`), so
 * every one that arrives is kept. Judged by its LCP, the way a page an SDK
 * reports is. Never throws and is never waited on.
 */
export function measurePageLoad(
    path: string,
    values: Readonly<Partial<Record<"lcp" | "fcp" | "ttfb" | "inp" | "cls", number>>>,
    now: number = Date.now()
): void {
    const durationMs = values.lcp ?? values.fcp ?? values.ttfb ?? 0;
    recordOwnTiming({ name: path, op: "pageload", method: null, durationMs, values: { duration: durationMs, ...values }, now });
}

function recordOwnTiming(input: {
    name: string;
    op: string;
    method: string | null;
    durationMs: number;
    values: Readonly<Record<string, number>>;
    now: number;
}): void {
    void (async () => {
        const project = await systemProject();
        if (!project) return;
        const [perf, store] = await Promise.all([
            import("@/lib/telemetry/performance"),
            import("@/lib/telemetry/performance-store")
        ]);
        await store.recordTransaction(project, {
            name: perf.routeName(input.name, "url"),
            op: input.op,
            eventId: null,
            durationMs: input.durationMs,
            values: input.values,
            release: buildStamp(),
            environment: process.env.NODE_ENV === "production" ? "production" : "development",
            url: null,
            method: input.method,
            spans: [],
            at: new Date(input.now)
        });
    })().catch((error: unknown) => console.error("polaris: could not time a request:", error));
}

/**
 * Record something that went wrong inside Polaris.
 *
 * `where` is what the event is tagged with - the request path, the job name, the
 * handler that caught it - and is what makes a list of the dashboard's own
 * failures readable rather than a wall of identical titles.
 */
export async function captureInternal(
    caught: unknown,
    where: { transaction?: string | null; level?: core.TelemetryLevel; tags?: Record<string, string> } = {}
): Promise<void> {
    try {
        if (!withinBurst(Date.now())) return;

        const project = await systemProject();
        // Before the first account exists there is nothing to own the project
        // and nobody to read it. The next failure after that opens it.
        if (!project) return;

        const error =
            caught instanceof Error
                ? caught
                : new Error(typeof caught === "string" ? caught : JSON.stringify(caught ?? "unknown"));

        const frames = framesOf(error);
        const read: Parameters<typeof core.fingerprintOf>[0] = {
            type: error.name || "Error",
            value: error.message || "Unknown error",
            culprit: where.transaction ?? "",
            frames
        };

        await captureEvent(project, {
            eventId: null,
            level: where.level ?? "error",
            type: read.type,
            value: read.value,
            culprit:
                frames.find((frame) => frame.inApp)?.function ??
                where.transaction ??
                "",
            platform: "node",
            release: buildStamp(),
            // The container this ran in. Left null, every one of Polaris' own
            // events looked like it came from the same nowhere, which on a
            // deployment with more than one of anything is the first question.
            environment: process.env.NODE_ENV === "production" ? "production" : "development",
            serverName: os.hostname() || null,
            transaction: where.transaction ?? null,
            url: null,
            method: null,
            user: null,
            userKey: null,
            tags: { ...where.tags, source: "polaris" },
            frames,
            breadcrumbs: [],
            // The same facts Polaris asks every other reporter for. Without
            // them its own events were the thinnest thing on the screen - a
            // sentence, one minified frame, and no way to tell which machine,
            // which build or which runtime - on the one project where nobody
            // can go and add an SDK to find out.
            contexts: hereContexts(),
            request: null,
            sdk: { name: "polaris", version: buildStamp() ?? "" },
            ip: null,
            at: new Date(),
            fingerprint: core.fingerprintOf(read)
        });
    } catch {
        // The thing being reported already happened. Failing to write it down is
        // not worth a second failure on top.
    }
}

/**
 * A performance report one of the phone apps sent from its settings
 * (`lib/phone-perf.ts`), into Polaris' own project as an `info` event, so the
 * administrator reads "the app lags" with the numbers next to it: one crumb per
 * slow thing the phone recorded, a summary per kind, and the streams it had
 * open. All reports group into one issue; each is an event under it. Never
 * throws.
 */
export async function capturePhonePerformance(
    report: phonePerf.PhonePerfReport,
    user: { id: string; label: string }
): Promise<void> {
    try {
        const project = await systemProject();
        if (!project) return;
        const summary = phonePerf.summarizePerf(report.records);
        const value =
            summary.map((line) => `${line.kind}: ${line.count} (worst ${line.worstMs} ms${line.dropped ? `, ${line.dropped} frames dropped` : ""})`).join("; ") ||
            "nothing slow recorded";
        const read: Parameters<typeof core.fingerprintOf>[0] = {
            type: "PhoneAppPerformance",
            value: `${value}; ${report.streams.length} streams over ${report.protocol || "unknown"}`,
            culprit: "phone-app",
            frames: []
        };
        const field = (key: string, value: string | number | null) => ({ key, value: value === null ? "" : String(value) });
        await captureEvent(project, {
            eventId: null,
            level: "info",
            type: read.type,
            value: read.value,
            culprit: read.culprit,
            platform: "javascript",
            release: buildStamp(),
            environment: process.env.NODE_ENV === "production" ? "production" : "development",
            serverName: os.hostname() || null,
            transaction: report.path,
            url: null,
            method: null,
            user: user.label,
            userKey: `id:${user.id}`,
            tags: { source: "polaris", surface: "phone-app", protocol: report.protocol || "unknown" },
            frames: [],
            breadcrumbs: report.records.map((record) => ({
                at: null,
                type: "default",
                category: record.kind,
                message: `${record.label || record.kind} ${record.duration} ms`,
                level: "info" as const,
                data: [
                    field("at_ms", record.at),
                    field("path", record.path),
                    ...(record.dropped ? [field("frames_dropped", record.dropped)] : []),
                    ...(record.protocol ? [field("protocol", record.protocol)] : [])
                ]
            })),
            contexts: [
                {
                    name: "device",
                    fields: [
                        field("screen", `${report.screen.width}x${report.screen.height}@${report.screen.ratio}`),
                        field("memory_mb", report.memoryMb),
                        field("processor_count", report.cores),
                        field("uptime_ms", report.uptimeMs)
                    ]
                },
                {
                    name: "streams",
                    fields: [
                        field("protocol", report.protocol),
                        field("open", report.streams.length),
                        ...report.streams.map((stream, index) => field(`stream_${index + 1}`, `${stream.path} (open since ${stream.openedAt} ms)`))
                    ]
                },
                ...summary.map((line) => ({
                    name: `slow_${line.kind}`,
                    fields: [field("count", line.count), field("worst_ms", line.worstMs), field("frames_dropped", line.dropped)]
                }))
            ],
            request: null,
            sdk: { name: "polaris", version: buildStamp() ?? "" },
            ip: null,
            at: new Date(),
            // One issue for every report, whatever its numbers say.
            fingerprint: core.fingerprintOf(read, ["phone-app-performance"])
        });
    } catch (error) {
        console.error("polaris: could not record a phone performance report:", error);
    }
}

/**
 * Catch what the process itself reports, which is where the failures nobody
 * else sees turn up.
 *
 * Installed beside the handlers that keep the server alive rather than instead
 * of them: the console line is what somebody reading container logs looks for,
 * and this is what somebody who was not watching finds afterwards.
 */
export function watchProcessFailures(): void {
    process.on("uncaughtException", (error) => {
        void captureInternal(error, { level: "fatal", transaction: "uncaughtException" });
    });
    process.on("unhandledRejection", (reason) => {
        void captureInternal(reason, { level: "error", transaction: "unhandledRejection" });
    });
}

/** Set while an error is being written down, so a failure inside the writing
 *  cannot report itself and start again. */
let reporting = false;

/**
 * The failure Polaris HANDLED, which is nearly all of them.
 *
 * The two hooks above catch a process falling over, and a process that falls
 * over is the rare case. What actually happens is caught, logged with
 * `console.error`, and carried on from - the noise model that would not load,
 * the route that could not be published, the storage that was away, the
 * notification rules that could not be resolved. Every one of those is Polaris
 * telling somebody what went wrong, into a container log the person running it
 * is never going to open. The Telemetry screen said "and what Polaris reports
 * about itself" and showed none of it.
 *
 * So the error console is the seam. One place, rather than a call added to two
 * hundred catch blocks that the two hundred and first would then be missing -
 * and it catches the ones written before this existed, which is the whole point.
 *
 * An `Error` among the arguments is used as the error, because it carries the
 * stack that makes the grouping worth anything; otherwise the line itself is the
 * message. The prefix Polaris writes - "polaris:", "avatars:", "mcp:" - becomes
 * the transaction, so the list reads as a list of places rather than a wall of
 * identical titles.
 *
 * The original console call always happens first and always happens: this adds a
 * reader, it does not replace the one that exists.
 */
export function watchLoggedFailures(): void {
    const original = console.error.bind(console);
    console.error = (...args: unknown[]): void => {
        original(...args);
        // A failure inside the capture reaches this again, and a report that
        // reports itself is how one bad minute becomes a full disk.
        if (reporting) return;
        reporting = true;
        try {
            const error = args.find((arg): arg is Error => arg instanceof Error);
            const said = args
                .filter((arg) => !(arg instanceof Error))
                .map((arg) => (typeof arg === "string" ? arg : safeText(arg)))
                .join(" ")
                .trim();
            // Nothing said and nothing thrown is a console call with no content
            // to group on, and an issue with no title helps nobody.
            if (!error && !said) return;
            void captureInternal(error ?? said, {
                transaction: placeOf(said),
                tags: { via: "console" }
            });
        } finally {
            reporting = false;
        }
    };
}

/** Where a logged line came from, from the prefix Polaris writes in front of
 *  them. "console.error" for a line that carries none, which is honest about
 *  knowing nothing rather than inventing a place. */
function placeOf(said: string): string {
    const prefix = /^([a-z][a-z0-9 -]{0,30}):/i.exec(said);
    return prefix?.[1]?.trim() || "console.error";
}

/** Whatever this is, as one line, without throwing on something circular - which
 *  is a real thing to be handed by a logger. */
function safeText(value: unknown): string {
    try {
        return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
    } catch {
        return String(value);
    }
}
