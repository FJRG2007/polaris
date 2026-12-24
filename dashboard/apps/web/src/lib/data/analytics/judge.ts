/**
 * The small judgments the analytics screens make about what the catalog said:
 * whether a table is carrying dead weight, whether an index earns its room, and
 * whether a statement reads or writes.
 *
 * Heuristics, and said to be: real index bloat needs `pgstattuple` or a full
 * scan of the index, neither of which a read-only look at someone's database
 * should do. What the catalog does give for free is how big the indexes are next
 * to the table they serve, and how much of the table is dead rows waiting for a
 * vacuum, and both are honest signals that something is worth a look.
 *
 * Pure: no database.
 */

export type Attention = "none" | "watch" | "high";

export interface WeightInput {
    readonly heapBytes: number;
    readonly indexBytes: number;
    readonly live: number | null;
    readonly dead: number | null;
}

export interface Weight {
    readonly level: Attention;
    /** Indexes' size over the table's own, null for a table with no heap yet. */
    readonly indexRatio: number | null;
    /** Dead rows over all rows, 0..1, null where the engine has no count. */
    readonly deadRatio: number | null;
    /** Which signal raised it, so the screen can say why in words. */
    readonly reasons: readonly ("indexes" | "dead")[];
}

/** Below this an index set is too small for its ratio to mean anything. */
const INDEX_FLOOR_BYTES = 8 * 1024 * 1024;

/** Fewer dead rows than this is churn, not a backlog. */
const DEAD_FLOOR = 1000;

/**
 * How heavy a table's indexes and dead rows are for what it holds.
 *
 * Indexes bigger than the table itself are the classic sign of bloat or of
 * indexes nobody needs; past three times it is loud. Dead rows are a backlog once
 * a fifth of the table is dead, and urgent at half.
 */
export function tableWeight(input: WeightInput): Weight {
    const indexRatio = input.heapBytes > 0 ? input.indexBytes / input.heapBytes : null;
    const total = (input.live ?? 0) + (input.dead ?? 0);
    const deadRatio = input.dead === null || input.live === null || total <= 0 ? null : input.dead / total;
    const reasons: ("indexes" | "dead")[] = [];
    let level: Attention = "none";
    const raise = (to: Attention) => {
        if (to === "high" || level === "none") level = to;
    };
    if (indexRatio !== null && input.indexBytes >= INDEX_FLOOR_BYTES && indexRatio > 1) {
        reasons.push("indexes");
        raise(indexRatio > 3 ? "high" : "watch");
    }
    if (deadRatio !== null && (input.dead ?? 0) >= DEAD_FLOOR && deadRatio > 0.2) {
        reasons.push("dead");
        raise(deadRatio > 0.5 ? "high" : "watch");
    }
    return { level, indexRatio, deadRatio, reasons };
}

/** Cache hit percentage from hits and reads, null when nothing was read. */
export function hitPercent(hits: number | null, reads: number | null): number | null {
    if (hits === null || reads === null) return null;
    const total = hits + reads;
    return total <= 0 ? null : (hits / total) * 100;
}

/** Share of scans that used an index, null for a table never scanned. */
export function indexScanShare(seq: number, idx: number): number | null {
    const total = seq + idx;
    return total <= 0 ? null : (idx / total) * 100;
}

/**
 * An index is unused when it has never been scanned since statistics began and
 * is not what enforces a constraint. A unique or primary key index earns its
 * room by refusing duplicates whether or not a query ever reads it.
 */
export function indexUnused(input: {
    readonly scans: number;
    readonly unique: boolean;
    readonly primary: boolean;
}): boolean {
    return input.scans === 0 && !input.unique && !input.primary;
}

export type StatementKind = "read" | "write" | "other";

/**
 * The regular expressions the database and this module both use to sort a
 * statement, written once so the aggregate Postgres computes and the labels shown
 * beside each statement cannot disagree. Portable between JavaScript and
 * PostgreSQL's regex flavor: no word-boundary escapes, whose meaning differs.
 */
export const WRITE_START = "^\\s*(insert|update|delete|merge|copy)(\\s|$)";
export const WRITE_IN_WITH = "(^|[\\s(])(insert\\s+into|update|delete\\s+from|merge\\s+into)\\s";
export const READ_START = "^\\s*(select|with|table|values|show|explain)(\\s|$|\\()";

/** Whether a normalized statement reads, writes, or is something else (DDL, utility). */
export function statementKind(text: string): StatementKind {
    if (new RegExp(WRITE_START, "i").test(text)) return "write";
    if (new RegExp(READ_START, "i").test(text)) {
        // A WITH that ends in a write is a write, whatever it starts with.
        if (/^\s*with\s/i.test(text) && new RegExp(WRITE_IN_WITH, "i").test(text)) return "write";
        return "read";
    }
    return "other";
}

/** A statement's slow end, estimated from its mean and spread. Not a measured percentile. */
export function estimateP95(meanMs: number, stddevMs: number, maxMs: number): number {
    return Math.min(maxMs > 0 ? maxMs : Infinity, meanMs + 1.645 * stddevMs);
}
