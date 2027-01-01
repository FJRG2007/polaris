/**
 * A trace: everything one request did, across every service that reported a part of it.
 * Pure: what the store writes, and how a trace is laid out to be read.
 */

import type { PerfReading } from "./performance";

export interface TraceSpan {
    readonly traceId: string;
    readonly id: string;
    readonly parentId: string | null;
    readonly name: string;
    readonly op: string;
    readonly service: string;
    readonly release: string | null;
    readonly environment: string | null;
    /** Epoch ms, with the fraction the reporter measured. */
    readonly startMs: number;
    readonly durationMs: number;
    readonly failed: boolean;
    readonly attributes: Readonly<Record<string, string>>;
}

const HEX_TRACE = /^[0-9a-f]{32}$/;
const HEX_SPAN = /^[0-9a-f]{16}$/;

const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The spans of a transaction an error client reported, or none when it names no trace. */
export function spansOfTransaction(payload: unknown, reading: PerfReading): TraceSpan[] {
    const trace = record(record(record(payload).contexts).trace);
    const traceId = String(trace.trace_id ?? "").toLowerCase();
    const rootId = String(trace.span_id ?? "").toLowerCase();
    if (!HEX_TRACE.test(traceId) || !HEX_SPAN.test(rootId)) return [];
    const parent = String(trace.parent_span_id ?? "").toLowerCase();
    const startMs = reading.at.getTime() - reading.durationMs;
    const common = {
        traceId,
        service: String(record(payload).server_name ?? "").slice(0, 200),
        release: reading.release,
        environment: reading.environment
    };
    return [
        {
            ...common,
            id: rootId,
            parentId: HEX_SPAN.test(parent) ? parent : null,
            name: reading.name,
            op: reading.op,
            startMs,
            durationMs: reading.durationMs,
            failed: failedStatus(trace.status),
            attributes: {}
        },
        ...reading.spans
            .filter((span) => HEX_SPAN.test(span.id))
            .map((span) => ({
                ...common,
                id: span.id,
                parentId: span.parentId,
                name: span.description || span.op || "span",
                op: span.op,
                startMs: startMs + span.offsetMs,
                durationMs: span.durationMs,
                failed: failedStatus(span.status),
                attributes: {}
            }))
    ];
}

/** A Sentry status is a word; anything that is neither fine nor called off is a failure. */
function failedStatus(status: unknown): boolean {
    return typeof status === "string" && status !== "" && !["ok", "unset", "cancelled", "unknown"].includes(status);
}

/** What a trace says about itself from some of its spans. */
export interface TraceSummary {
    readonly traceId: string;
    readonly name: string;
    readonly service: string;
    /** Whether these spans hold where it all began, which is what it is named by. */
    readonly rooted: boolean;
    readonly environment: string | null;
    readonly release: string | null;
    readonly startMs: number;
    readonly endMs: number;
    readonly spans: readonly TraceSpan[];
    readonly errors: number;
}

export function summarize(spans: readonly TraceSpan[]): TraceSummary[] {
    const byTrace = new Map<string, TraceSpan[]>();
    for (const span of spans) {
        const held = byTrace.get(span.traceId);
        if (held) held.push(span);
        else byTrace.set(span.traceId, [span]);
    }
    return [...byTrace].map(([traceId, held]) => {
        const first = held.reduce((a, b) => (b.startMs < a.startMs ? b : a));
        const root = held.find((span) => span.parentId === null) ?? null;
        const named = root ?? first;
        return {
            traceId,
            name: named.name,
            service: named.service,
            rooted: root !== null,
            environment: named.environment,
            release: named.release,
            startMs: first.startMs,
            endMs: Math.max(...held.map((span) => span.startMs + span.durationMs)),
            spans: held,
            errors: held.filter((span) => span.failed).length
        };
    });
}

export interface TraceRow extends TraceSpan {
    readonly depth: number;
    /** From the start of the trace. */
    readonly offsetMs: number;
    /** How many spans are under it, at any depth. */
    readonly under: number;
}

/** The spans in reading order: each one followed by what it called. One whose caller
 *  never reported stands at the top, and one reported twice is drawn once. */
export function layOut(spans: readonly TraceSpan[]): TraceRow[] {
    const byId = new Map(spans.map((span) => [span.id, span]));
    const children = new Map<string | null, TraceSpan[]>();
    for (const span of byId.values()) {
        const parent = span.parentId !== null && span.parentId !== span.id && byId.has(span.parentId) ? span.parentId : null;
        const held = children.get(parent);
        if (held) held.push(span);
        else children.set(parent, [span]);
    }
    for (const held of children.values()) held.sort((a, b) => b.startMs - a.startMs);
    const from = Math.min(...[...byId.values()].map((span) => span.startMs));
    const rows: (TraceRow & { under: number })[] = [];
    const placed = new Set<string>();
    const walk = (roots: readonly TraceSpan[]) => {
        // Its own stack: a chain of calls can be deeper than the engine's.
        const waiting = roots.map((span) => ({ span, depth: 0, above: [] as number[] }));
        while (waiting.length > 0) {
            const { span, depth, above } = waiting.pop()!;
            if (placed.has(span.id)) continue;
            placed.add(span.id);
            const at = rows.length;
            rows.push({ ...span, depth, offsetMs: span.startMs - from, under: 0 });
            const parent = above.at(-1);
            if (parent !== undefined) rows[parent]!.under += 1;
            for (const child of children.get(span.id) ?? []) waiting.push({ span: child, depth: depth + 1, above: [at] });
        }
    };
    walk(children.get(null) ?? []);
    // Spans that name each other as callers have no top: drawn all the same.
    for (const span of byId.values()) if (!placed.has(span.id)) walk([span]);
    // Each row counted its direct calls; from the bottom up, add theirs.
    for (let at = rows.length - 1; at >= 0; at -= 1) {
        for (let above = at - 1; above >= 0; above -= 1) {
            if (rows[above]!.depth >= rows[at]!.depth) continue;
            rows[above]!.under += rows[at]!.under;
            break;
        }
    }
    return rows;
}

/** The rows left once some are folded. */
export function visibleRows(rows: readonly TraceRow[], folded: ReadonlySet<string>): TraceRow[] {
    const shown: TraceRow[] = [];
    let hiddenBelow = Number.POSITIVE_INFINITY;
    for (const row of rows) {
        if (row.depth > hiddenBelow) continue;
        hiddenBelow = folded.has(row.id) ? row.depth : Number.POSITIVE_INFINITY;
        shown.push(row);
    }
    return shown;
}

/** Where an OpenTelemetry exporter reports for the project a DSN names. The key is in
 *  the path because an exporter is given one address and nothing else. */
export function otlpEndpointFor(dsn: string): string {
    const match = /^(https?:\/\/)([^@/]+)@([^/]+)(\/.*)?\/api\/telemetry\/(\d+)$/.exec(dsn);
    return match ? `${match[1]}${match[3]}${match[4] ?? ""}/api/telemetry/api/${match[5]}/otlp/${match[2]}` : "";
}

/**
 * How much of a project's traffic is kept as traces, decided a minute at a time.
 *
 * Every request of a quiet service is worth keeping, and a busy one would fill the disk
 * with copies of the same thing. Past the budget the share kept is halved, and it grows
 * back when the traffic falls. Which traces stay is read off their own id, so every
 * service that reports a part of one makes the same choice.
 */
export class TraceSampler {
    private readonly held = new Map<string, { minute: number; spans: number; share: number; cut: boolean }>();
    public constructor(private readonly budget: number) {}

    /** The spans to keep of these, counted against the project's minute. */
    public take(projectId: string, spans: readonly TraceSpan[], now: number): readonly TraceSpan[] {
        const minute = Math.floor(now / 60_000);
        let state = this.held.get(projectId);
        if (!state) {
            if (this.held.size >= 10_000) this.held.clear();
            state = { minute, spans: 0, share: 1, cut: false };
            this.held.set(projectId, state);
        }
        if (state.minute !== minute) {
            if (!state.cut && state.spans < this.budget / 2) state.share = Math.min(1, state.share * 2);
            Object.assign(state, { minute, spans: 0, cut: false });
        }
        const { share } = state;
        const kept = share === 1 ? spans : spans.filter((span) => parseInt(span.traceId.slice(-8), 16) / 2 ** 32 < share);
        state.spans += kept.length;
        if (state.spans > this.budget) Object.assign(state, { spans: 0, share: share / 2, cut: true });
        return kept;
    }
}
