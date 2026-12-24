/**
 * The Polaris database as a stream of JSON.
 *
 * The copy keeps the `polaris-backup` version 1 shape - one object whose
 * `tables` maps a model to its rows - but is written a page at a time, so no
 * table (and never the whole database) is held in memory or built into one
 * string. A database past V8's maximum string length is exactly the case that
 * used to fail with "Invalid string length".
 *
 * The output is still valid JSON, so a small file reads with `JSON.parse`; a
 * large one needs a streaming parser, as any reader of a file this size would.
 */

/** Rows read per round trip; bounds memory regardless of table size. */
export const SNAPSHOT_PAGE_SIZE = 500;

export interface SnapshotField {
    readonly name: string;
    readonly kind: string;
    readonly isId?: boolean;
    readonly isUnique?: boolean;
    readonly isRequired?: boolean;
}

interface SnapshotKey {
    readonly name?: string | null;
    readonly fields: readonly string[];
}

export interface SnapshotModel {
    readonly name: string;
    readonly fields: readonly SnapshotField[];
    readonly primaryKey?: SnapshotKey | null;
    readonly uniqueIndexes?: readonly SnapshotKey[];
}

type Row = Record<string, unknown>;
type Delegate = { findMany?: (args?: unknown) => Promise<unknown[]> };
export type SnapshotClient = Record<string, Delegate | undefined>;

/** How a model's rows are put in a stable order and resumed after a row. */
export interface Paging {
    readonly order: string[];
    /**
     * A filter for the rows strictly after `row` in `order`, or null when the
     * model has no non-null unique key. It compares values, so it holds even
     * when `row` itself has been deleted since it was read.
     */
    readonly after: ((row: Row) => Record<string, unknown>) | null;
}

/** Rows whose `fields` tuple sorts strictly after `row`'s, in ascending order. */
function keysetAfter(fields: readonly string[], row: Row): Record<string, unknown> {
    if (fields.length === 1) {
        const only = fields[0] as string;
        return { [only]: { gt: row[only] } };
    }
    return {
        OR: fields.map((field, index) => ({
            AND: [
                ...fields.slice(0, index).map((prior) => ({ [prior]: { equals: row[prior] } })),
                { [field]: { gt: row[field] } }
            ]
        }))
    };
}

/**
 * Primary key, else a single-column id, else a required unique column, else a
 * unique index over required columns. A nullable key cannot be walked by
 * value, since NULL compares to nothing.
 */
export function pagingOf(model: SnapshotModel): Paging {
    const scalars = model.fields.filter((field) => field.kind !== "object");
    const required = new Set(
        scalars.filter((field) => field.isRequired).map((field) => field.name)
    );
    const idField = scalars.find((field) => field.isId);
    const uniqueField = scalars.find((field) => field.isUnique && field.isRequired);
    const key: SnapshotKey | undefined =
        (model.primaryKey?.fields.length ? model.primaryKey : undefined) ??
        (idField ? { fields: [idField.name] } : undefined) ??
        (uniqueField ? { fields: [uniqueField.name] } : undefined) ??
        model.uniqueIndexes?.find(
            (entry) => entry.fields.length > 0 && entry.fields.every((field) => required.has(field))
        );
    if (!key) {
        // No usable unique key: order by every column so pages are at least
        // deterministic, and walk them by offset (see `snapshotChunks`).
        return { order: scalars.map((field) => field.name), after: null };
    }
    const fields = [...key.fields];
    return { order: fields, after: (row) => keysetAfter(fields, row) };
}

/** BigInt is tagged so it round-trips; Bytes keep Buffer's JSON shape. */
export function snapshotReplacer(_key: string, value: unknown): unknown {
    if (typeof value === "bigint") return `__bigint__${value.toString()}`;
    if (value instanceof Uint8Array) return { type: "Buffer", data: Array.from(value) };
    return value;
}

export interface SnapshotStats {
    models: number;
    rows: number;
}

/**
 * Yield the snapshot as small string chunks. Nothing here is larger than one
 * page of rows, so a consumer that honors backpressure bounds memory.
 */
export async function* snapshotChunks(
    client: SnapshotClient,
    models: readonly SnapshotModel[],
    createdAt: Date,
    stats: SnapshotStats = { models: 0, rows: 0 },
    pageSize: number = SNAPSHOT_PAGE_SIZE
): AsyncGenerator<string> {
    yield `{"format":"polaris-backup","version":1,"createdAt":${JSON.stringify(createdAt.toISOString())},"tables":{`;
    let firstTable = true;
    for (const model of models) {
        const key = model.name.charAt(0).toLowerCase() + model.name.slice(1);
        const delegate = client[key];
        if (!delegate?.findMany) continue;
        stats.models++;
        yield `${firstTable ? "" : ","}${JSON.stringify(model.name)}:[`;
        firstTable = false;
        const paging = pagingOf(model);
        const orderBy = paging.order.map((field) => ({ [field]: "asc" }));
        let last: Row | null = null;
        let offset = 0;
        let first = true;
        for (;;) {
            const args: Record<string, unknown> = { orderBy, take: pageSize };
            if (paging.after) {
                if (last) args.where = paging.after(last);
            } else {
                args.skip = offset;
            }
            const page = (await delegate.findMany(args)) as Row[];
            if (page.length === 0) break;
            const body = page.map((row) => JSON.stringify(row, snapshotReplacer)).join(",");
            yield `${first ? "" : ","}${body}`;
            first = false;
            stats.rows += page.length;
            last = page[page.length - 1] ?? null;
            offset += page.length;
            if (page.length < pageSize) break;
        }
        yield "]";
    }
    yield "}}";
}
