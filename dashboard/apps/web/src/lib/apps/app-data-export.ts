/**
 * An app's own data as one file: what the uninstall dialog offers to download
 * before the data goes, and what a reinstall reads back.
 *
 * The file holds every table of the app's schema (`app_<id>`), the names of the
 * migrations that built them, and its settings (`<id>.` keys). Reading it back
 * needs the app installed again, so its migrations have built the tables:
 * rows go into the tables of the same name that exist now, parents before
 * children, through `json_populate_recordset` with parameters bound, and a row
 * whose key is already there is left as it is - so importing twice adds
 * nothing. Identifiers are only ever names Postgres itself listed for the
 * schema, quoted; nothing from the file is spliced into SQL.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { appSchema, hostMigrationDb, type MigrationTx } from "@/lib/app-bundles/migrations";

export const APP_DATA_FORMAT = "polaris.app-data";

/** Rows per table an export carries; a larger table is refused rather than cut short. */
export const MAX_ROWS_PER_TABLE = 200_000;
/** The largest file an import reads. */
export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const CHUNK = 500;

const AppIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const TableName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);

export const AppDataFileSchema = z.object({
    format: z.literal(APP_DATA_FORMAT),
    version: z.literal(1),
    app: AppIdSchema,
    appVersion: z.string().max(64).optional(),
    exportedAt: z.string().datetime(),
    migrations: z.array(z.string().max(200)).max(10_000),
    tables: z.record(TableName, z.array(z.record(z.string(), z.unknown())).max(MAX_ROWS_PER_TABLE)),
    settings: z.record(z.string().max(200), z.string().max(1_000_000))
});

export type AppDataFile = z.infer<typeof AppDataFileSchema>;

/** Too much to put in one file here. */
export class AppDataTooLarge extends Error {}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function tablesOf(tx: MigrationTx, schema: string): Promise<string[]> {
    const rows = await tx.query<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' AND table_name <> '_polaris_migrations' ORDER BY table_name",
        schema
    );
    return rows.map((row) => row.name);
}

/** The tables of `schema` with every table a foreign key points at before the table pointing at it. */
async function parentsFirst(tx: MigrationTx, schema: string, tables: readonly string[]): Promise<string[]> {
    const edges = await tx.query<{ child: string; parent: string }>(
        "SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid JOIN pg_namespace n ON n.oid = k.connamespace WHERE k.contype = 'f' AND n.nspname = $1",
        schema
    );
    return orderTables(tables, edges);
}

/** Pure: `tables` ordered parents first; a cycle keeps the order it was given. */
export function orderTables(
    tables: readonly string[],
    edges: readonly { readonly child: string; readonly parent: string }[]
): string[] {
    const ordered: string[] = [];
    const placed = new Set<string>();
    const visiting = new Set<string>();
    const visit = (table: string) => {
        if (placed.has(table) || visiting.has(table)) return;
        visiting.add(table);
        for (const edge of edges) if (edge.child === table && edge.parent !== table && tables.includes(edge.parent)) visit(edge.parent);
        visiting.delete(table);
        placed.add(table);
        ordered.push(table);
    };
    for (const table of tables) visit(table);
    return ordered;
}

async function hasSchema(tx: MigrationTx, schema: string): Promise<boolean> {
    const rows = await tx.query<{ found: number }>("SELECT 1 AS found FROM information_schema.schemata WHERE schema_name = $1", schema);
    return rows.length > 0;
}

/** Everything app `id` keeps of its own, as the file the uninstall dialog downloads. */
export async function exportAppData(id: string, appVersion?: string): Promise<AppDataFile> {
    const app = AppIdSchema.parse(id);
    const schema = appSchema(app);
    const db = await hostMigrationDb();
    const { tables, migrations } = await db.transaction(async (tx) => {
        const found: Record<string, Record<string, unknown>[]> = {};
        if (!(await hasSchema(tx, schema))) return { tables: found, migrations: [] as string[] };
        for (const table of await tablesOf(tx, schema)) {
            const [counted] = await tx.query<{ count: bigint | number }>(`SELECT count(*) AS count FROM ${quote(schema)}.${quote(table)}`);
            if (Number(counted?.count ?? 0) > MAX_ROWS_PER_TABLE) throw new AppDataTooLarge(table);
            const [row] = await tx.query<{ rows: Record<string, unknown>[] | null }>(
                `SELECT coalesce(json_agg(t), '[]'::json) AS rows FROM (SELECT * FROM ${quote(schema)}.${quote(table)}) t`
            );
            found[table] = row?.rows ?? [];
        }
        const applied = await tx.query<{ name: string }>(`SELECT name FROM ${quote(schema)}."_polaris_migrations" ORDER BY name`).catch(() => []);
        return { tables: found, migrations: applied.map((one) => one.name) };
    });
    const settings = await prisma.setting.findMany({ where: { key: { startsWith: `${app}.` } }, select: { key: true, value: true } });
    return {
        format: APP_DATA_FORMAT,
        version: 1,
        app,
        ...(appVersion ? { appVersion } : {}),
        exportedAt: new Date().toISOString(),
        migrations,
        tables,
        settings: Object.fromEntries(settings.map((setting) => [setting.key, setting.value]))
    };
}

export interface AppDataImport {
    /** Rows written, per table. */
    readonly rows: Readonly<Record<string, number>>;
    /** Tables in the file this install does not have, left out. */
    readonly skipped: readonly string[];
    readonly settings: number;
}

/**
 * Read a file `exportAppData` wrote back into app `id`, installed again. Throws
 * when the file is for another app or does not read; one transaction, so a
 * failure keeps nothing of it.
 */
export async function importAppData(id: string, raw: unknown): Promise<AppDataImport> {
    const app = AppIdSchema.parse(id);
    const file = AppDataFileSchema.parse(raw);
    if (file.app !== app) throw new Error("That file is another app's data.");
    const schema = appSchema(app);
    const db = await hostMigrationDb();
    const written: Record<string, number> = {};
    const skipped: string[] = [];
    await db.transaction(async (tx) => {
        await tx.execute("SELECT pg_advisory_xact_lock(hashtext($1))", `polaris.app-migrations.${app}`);
        const present = (await hasSchema(tx, schema)) ? await tablesOf(tx, schema) : [];
        for (const table of Object.keys(file.tables)) if (!present.includes(table)) skipped.push(table);
        const order = await parentsFirst(tx, schema, present.filter((table) => table in file.tables));
        for (const table of order) {
            const rows = file.tables[table] ?? [];
            let count = 0;
            for (let at = 0; at < rows.length; at += CHUNK) {
                count += Number(
                    await tx.execute(
                        `INSERT INTO ${quote(schema)}.${quote(table)} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_recordset(NULL::${quote(schema)}.${quote(table)}, $1::json) ON CONFLICT DO NOTHING`,
                        JSON.stringify(rows.slice(at, at + CHUNK))
                    )
                );
            }
            written[table] = count;
        }
        // A counter behind a key moves past what came back, so the next row the app adds does not collide.
        const counters = await tx.query<{ table_name: string; column_name: string }>(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1 AND (is_identity = 'YES' OR column_default LIKE 'nextval(%')",
            schema
        );
        for (const counter of counters) {
            if (!order.includes(counter.table_name)) continue;
            const target = `${quote(schema)}.${quote(counter.table_name)}`;
            await tx.query(
                `SELECT setval(pg_get_serial_sequence($1, $2), GREATEST((SELECT coalesce(max(${quote(counter.column_name)}), 0) FROM ${target}), 1))`,
                target,
                counter.column_name
            );
        }
    });
    const settings = Object.entries(file.settings).filter(([key]) => key.startsWith(`${app}.`));
    for (const [key, value] of settings) {
        await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    }
    return { rows: written, skipped, settings: settings.length };
}
