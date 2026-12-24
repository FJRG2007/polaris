"use server";

/**
 * Everything the database browser calls.
 *
 * Two gates on every one of them, in this order: `deploy.read` says the app
 * exists for this account at all, and the connection has to be one this account
 * saved - which is what `addressOf` proves before it hands back an address. A
 * connection id in a request is a request, not a permission.
 *
 * Failures come back as `{ error }` rather than thrown, because every caller is a
 * panel with somewhere to put the sentence, and an engine's own error is usually
 * the most useful thing anybody can be told: "relation does not exist" is an
 * answer, and "something went wrong" is not. What is never passed on is the
 * address or the credential - those stay on this side.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { dataText } from "@/lib/data/words";
import { closeSessions, withDriver } from "@/lib/data/open";
import * as browser from "@/lib/data/browser";
import { readServerOptions } from "@/lib/server-options";
import { requirePermission } from "@/lib/session";
import { guardData } from "@/lib/data/action-guard";
import { DataRequestError } from "@/lib/data/driver";
import { getTranslations } from "@/lib/i18n/request";
import { rateLimit } from "@/lib/rate-limit-service";
import * as connections from "@/lib/data/connections";
import type { TableDraft } from "@/lib/data/row-edit";
import { readPrivateKey, SshKeyError } from "@/lib/data/ssh-key";
import { databaseChoiceSchema } from "@/lib/data/connection-schema";
import { engineStats, type DatabaseStats } from "@/lib/data/stats";
import { databaseInsights, type DatabaseInsights } from "@/lib/data/insights";
import * as analytics from "@/lib/data/analytics/service";
import { RANGE_KEYS } from "@/lib/data/analytics/series";
import type {
    EnableOutcome,
    SeriesReport,
    StatementsReport,
    TablesReport
} from "@/lib/data/analytics/types";
import { rowDeleteSchema, rowInsertSchema, tableDraftSchema } from "@/lib/data/row-edit-schema";
import type {
    DataColumn,
    DataNamespace,
    DataPage,
    DataRelation,
    QueryResult
} from "@/lib/data/driver";

const PATH = "/apps/databases";

/** The caller, or a refusal. Every action starts here. */
async function actor(): Promise<{ id: string }> {
    const user = await requirePermission("deploy.read");
    return { id: user.id };
}

/** Every failure answered the one way (`guardData`). */
const guard = guardData;

/** A body in the shape a form sends, or a refusal in the schema's own words. */
function parsed<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success) {
        throw new DataRequestError(
            result.error.issues[0]?.message ?? "That did not work. Nothing was changed."
        );
    }
    return result.data;
}

/** Everything this account can open: what it saved, what Polaris runs for it,
 *  and Polaris' own for whoever runs the instance. */
export async function listDatabasesAction(): Promise<{
    connections?: connections.DataConnectionView[];
    error?: string;
}> {
    const me = await actor();
    const result = await guard(() => connections.listOpenable(me.id));
    return result.error ? { error: result.error } : { connections: result.value };
}

/** The databases Polaris runs that this account can point a connection at. */
export async function listManagedAction(): Promise<{
    databases?: connections.ManagedOption[];
    error?: string;
}> {
    const me = await actor();
    const result = await guard(() => connections.listManagedOptions(me.id));
    return result.error ? { error: result.error } : { databases: result.value };
}

export async function saveConnectionAction(
    input: connections.SaveConnectionInput
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => connections.saveConnection(me.id, input));
    if (result.error) return { error: result.error };
    // An edit - an address, a password, the read-only switch - must not be
    // answered by a session opened for what it was before.
    if (result.value) closeSessions(me.id, result.value);
    revalidatePath(PATH);
    return { id: result.value };
}

export async function deleteConnectionAction(id: string): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => connections.deleteConnection(me.id, String(id)));
    if (result.error) return { error: result.error };
    closeSessions(me.id, String(id));
    revalidatePath(PATH);
    return {};
}

/**
 * How many connection attempts one account may make a minute, between the
 * test button, a save (which signs in to the SSH server) and the checks of a
 * changed key or certificate. Each one dials an address somebody typed with a
 * credential somebody typed, so without a ceiling the form is a way to guess
 * passwords against somebody's server - or against anybody's, through Polaris.
 */
const DIAL_LIMIT = 20;
const DIAL_WINDOW_MS = 60_000;

/** One attempt counted against the account, or the refusal to give. */
async function dialAllowed(userId: string): Promise<string | null> {
    const throttle = await rateLimit(`databases-dial:${userId}`, DIAL_LIMIT, DIAL_WINDOW_MS);
    if (throttle.ok) return null;
    const t = await getTranslations("databases");
    return t("refusals.tooManyAttempts", { seconds: Math.ceil(throttle.retryAfterMs / 1000) });
}

/**
 * How many browsing calls one account may make a minute - the tree, pages of
 * rows, statements, edits, the live stats. Each reaches somebody's database, so
 * a script must not be able to hammer one through Polaris; a person clicking
 * around, with the stats panel polling, stays far under it.
 */
const READ_LIMIT = 300;

/** One browsing call counted against the account, or the refusal to give. */
async function readAllowed(userId: string): Promise<string | null> {
    const throttle = await rateLimit(`databases-read:${userId}`, READ_LIMIT, DIAL_WINDOW_MS);
    if (throttle.ok) return null;
    const t = await getTranslations("databases");
    return t("refusals.tooManyReads", { seconds: Math.ceil(throttle.retryAfterMs / 1000) });
}

/** Open it and say what answered, which is the only test worth running. */
export async function testConnectionAction(
    id: string
): Promise<{ version?: string; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => browser.version(me.id, String(id)));
    return result.error ? { error: result.error } : { version: result.value };
}

/**
 * Open what the form describes, without saving it, and say what answered. The
 * same checks a save makes, and the same rule about which stored secrets an
 * edit keeps - a stored password is only sent to the address it was saved for.
 */
export async function testDraftAction(
    input: connections.SaveConnectionInput
): Promise<{ version?: string; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() =>
        connections.testDraft(me.id, input, (address) =>
            withDriver(address, (driver) => driver.version())
        )
    );
    return result.error ? { error: result.error } : { version: result.value };
}

/**
 * Read a private key the form was given, with ssh2's own parser, and say what
 * it is - or why it cannot be used: a public key, a locked one, a wrong
 * passphrase. Nothing is stored and the key is not sent back, only its type and
 * fingerprint. Counted separately from dialing, since it costs this server
 * CPU (an encrypted key's KDF) rather than anybody else a connection.
 */
export async function inspectKeyAction(
    key: string,
    passphrase: string | null
): Promise<{ type?: string; fingerprint?: string; error?: string }> {
    const me = await actor();
    const text = typeof key === "string" ? key : "";
    const phrase = typeof passphrase === "string" && passphrase !== "" ? passphrase : null;
    const t = await getTranslations("databases");
    if (text.length > 16_384) return { error: dataText(t, "That file is too large.") };
    const throttle = await rateLimit(`databases-key:${me.id}`, 30, DIAL_WINDOW_MS);
    if (!throttle.ok) {
        return {
            error: t("refusals.tooManyAttempts", {
                seconds: Math.ceil(throttle.retryAfterMs / 1000)
            })
        };
    }
    try {
        const read = readPrivateKey(text, phrase);
        return { type: read.type, fingerprint: read.fingerprint };
    } catch (error) {
        if (error instanceof SshKeyError) return { error: dataText(t, error.message) };
        console.error("databases: a private key could not be read", error);
        return { error: t("refusals.generic") };
    }
}

/** A saved connection's id, as a request carries one. */
const CONNECTION_GONE = "That connection is not there any more.";
const connectionIdSchema = z
    .string({ invalid_type_error: CONNECTION_GONE, required_error: CONNECTION_GONE })
    .uuid(CONNECTION_GONE);

/**
 * The public line of the SSH key a saved connection signs in with, for the
 * reader to put in the server's `authorized_keys`. Never the private key: it is
 * decrypted and read on this side, and only the public half comes back. Counted
 * with the key checks, since a key locked with a passphrase costs its KDF here.
 */
export async function sshPublicKeyAction(
    id: unknown
): Promise<{ publicKey?: string; error?: string }> {
    const me = await actor();
    const throttle = await rateLimit(`databases-key:${me.id}`, 30, DIAL_WINDOW_MS);
    if (!throttle.ok) {
        const t = await getTranslations("databases");
        return {
            error: t("refusals.tooManyAttempts", {
                seconds: Math.ceil(throttle.retryAfterMs / 1000)
            })
        };
    }
    const result = await guard(async () =>
        connections.savedPublicKey(me.id, parsed(connectionIdSchema, id))
    );
    return result.error ? { error: result.error } : { publicKey: result.value };
}

/** The SSH key the server presents now, next to the pinned one. Read without
 *  signing in. */
export async function checkHostKeyAction(
    id: string
): Promise<{ check?: connections.HostKeyCheck; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => connections.checkHostKey(me.id, String(id)));
    return result.error ? { error: result.error } : { check: result.value };
}

/** Pin the key the reader was shown, if it is still the one presented. */
export async function trustHostKeyAction(
    id: string,
    fingerprint: string
): Promise<{ fingerprint?: string; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() =>
        connections.trustHostKey(me.id, String(id), String(fingerprint))
    );
    if (result.error) return { error: result.error };
    closeSessions(me.id, String(id));
    revalidatePath(PATH);
    return { fingerprint: result.value };
}

/** The certificate the server presents now, next to the trusted one. */
export async function checkCertificateAction(
    id: string
): Promise<{ check?: connections.CertificateCheck; error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => connections.checkCertificate(me.id, String(id)));
    return result.error ? { error: result.error } : { check: result.value };
}

/** Trust the certificate the reader was shown, if it is still the one presented. */
export async function trustCertificateAction(
    id: string,
    fingerprint: string
): Promise<{ error?: string }> {
    const me = await actor();
    const refused = await dialAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() =>
        connections.trustCertificate(me.id, String(id), String(fingerprint))
    );
    if (result.error) return { error: result.error };
    closeSessions(me.id, String(id));
    revalidatePath(PATH);
    return {};
}

/**
 * Which database a call is for, as the server will open it. Absent or null is
 * the connection's own; any other name is checked for shape here and then has
 * to be on the server's own list before it is dialed.
 */
function databaseOf(database: unknown): string | null {
    return parsed(databaseChoiceSchema, database);
}

export async function browseAction(
    id: string,
    namespace: string | null,
    database?: string | null
): Promise<{
    shape?: string;
    namespaces?: DataNamespace[];
    relations?: DataRelation[];
    /** The schema the relations came from, so the screen names the one it is
     *  showing rather than choosing again and disagreeing. */
    namespace?: string | null;
    /** Every database on the server this connection may open (Postgres). */
    databases?: string[] | null;
    /** The one these were read from. */
    database?: string | null;
    error?: string;
}> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.browse(me.id, String(id), namespace, databaseOf(database))
    );
    return result.error ? { error: result.error } : { ...result.value };
}

export async function rowsAction(
    id: string,
    namespace: string | null,
    relation: string,
    query: browser.RowRequest,
    database?: string | null
): Promise<{ page?: DataPage; columns?: DataColumn[]; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.rows(me.id, String(id), namespace, relation, query, databaseOf(database))
    );
    return result.error ? { error: result.error } : { page: result.value };
}

export async function runAction(
    id: string,
    statement: string,
    database?: string | null
): Promise<{ results?: QueryResult[]; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.run(me.id, String(id), String(statement), databaseOf(database))
    );
    return result.error ? { error: result.error } : { results: result.value };
}

/**
 * Change one cell of one row.
 *
 * The only write this screen makes that is not a statement somebody typed, and
 * every guard it has is on the other side of this call: the connection's
 * read-only flag, the relation having to be one the connection holds, and the
 * edit having to name a whole primary key. Nothing is decided here beyond who is
 * asking.
 */
export async function updateCellAction(
    id: string,
    edit: {
        namespace: string | null;
        relation: string;
        column: string;
        value: string | null;
        key: Record<string, unknown>;
    },
    database?: string | null
): Promise<{ changed?: number; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.updateCell(
            me.id,
            String(id),
            {
                namespace: edit.namespace,
                relation: String(edit.relation),
                column: String(edit.column),
                value: edit.value === null ? null : String(edit.value),
                key: edit.key
            },
            databaseOf(database)
        )
    );
    return result.error ? { error: result.error } : { changed: result.value?.changed ?? 0 };
}

/**
 * Add one row, remove picked rows, create a table.
 *
 * The same gates `updateCellAction` leans on, all of them on the other side of
 * the call: the read-only flag, the relation having to be one the connection
 * holds, a removal naming whole primary keys, and a new table's names and types
 * coming from `row-edit.ts`. The shape is checked here against the schema the
 * forms validate with.
 */
export async function insertRowAction(
    id: string,
    insert: unknown,
    database?: string | null
): Promise<{ changed?: number; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.insertRow(me.id, String(id), parsed(rowInsertSchema, insert), databaseOf(database))
    );
    return result.error ? { error: result.error } : { changed: result.value?.changed ?? 0 };
}

export async function deleteRowsAction(
    id: string,
    removal: unknown,
    database?: string | null
): Promise<{ changed?: number; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.deleteRows(
            me.id,
            String(id),
            parsed(rowDeleteSchema, removal),
            databaseOf(database)
        )
    );
    return result.error ? { error: result.error } : { changed: result.value?.changed ?? 0 };
}

export async function createTableAction(
    id: string,
    draft: unknown,
    database?: string | null
): Promise<{ error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        browser.createTable(
            me.id,
            String(id),
            parsed(tableDraftSchema, draft) as TableDraft,
            databaseOf(database)
        )
    );
    return result.error ? { error: result.error } : {};
}

/** What one Redis key holds. Its own action because it is the one read that is
 *  about a single row rather than a page of them. */
export async function redisValueAction(
    id: string,
    namespace: string | null,
    key: string
): Promise<{ value?: browser.KeyValueView; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => browser.keyValue(me.id, String(id), namespace, String(key)));
    return result.error ? { error: result.error } : { value: result.value };
}

/** One reading of what the database is doing. Polled by the stats panel, which
 *  keeps the readings and draws the window. */
export async function statsAction(id: string): Promise<{ stats?: DatabaseStats; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => engineStats(me.id, String(id)));
    return result.error ? { error: result.error } : { stats: result.value };
}

/**
 * What is in the database and what it spends its time on.
 *
 * Asked once when the panel opens rather than on the poll: both answers change
 * over hours, and putting them on a five-second timer would mean a catalog scan
 * every five seconds for a chart nobody is watching change.
 */
export async function insightsAction(
    id: string
): Promise<{ insights?: DatabaseInsights; error?: string }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(() => databaseInsights(me.id, String(id)));
    return result.error ? { error: result.error } : { insights: result.value };
}

/* --------------------------------------------------------------------------
 * Activity: history, tables, statements.
 * ----------------------------------------------------------------------- */

const analyticsIdSchema = z.string().min(1).max(200);
const rangeSchema = z.enum(RANGE_KEYS as [string, ...string[]]);

/** The database the history is kept under: the one Polaris runs when it is
 *  one, so the Deploy screen and this one read the same readings. */
async function activityTarget(userId: string, id: string): Promise<analytics.Target> {
    const connectionId = parsed(analyticsIdSchema, id);
    const address = await connections.addressOf(userId, connectionId);
    const managedId = await connections.managedTargetOf(userId, connectionId);
    return {
        subject: managedId ? `m:${managedId}` : `c:${connectionId}`,
        kind: managedId ? "managed" : "connection",
        userId,
        ownerId: userId,
        address,
        managedId
    };
}

type Reply<T> = Promise<T & { error?: string }>;

/** The charts: counters turned into rates over the chosen range, from the
 *  history Polaris keeps, so it answers without touching the database. */
export async function activitySeriesAction(id: string, range: string): Reply<{ series?: SeriesReport }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        analytics.readSeries(
            await activityTarget(me.id, id),
            parsed(rangeSchema, range) as (typeof RANGE_KEYS)[number]
        )
    );
    return result.error ? { error: result.error } : { series: result.value };
}

/** Size and use per table and per index. */
export async function activityTablesAction(id: string): Reply<{ tables?: TablesReport }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () => analytics.readTablesFor(await activityTarget(me.id, id)));
    return result.error ? { error: result.error } : { tables: result.value };
}

/** Latency per statement, and whether the database is recording it. */
export async function activityStatementsAction(
    id: string
): Reply<{ statements?: StatementsReport }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        analytics.readStatementsFor(await activityTarget(me.id, id))
    );
    return result.error ? { error: result.error } : { statements: result.value };
}

/** Turn statement statistics on, where Polaris can. */
export async function enableStatementsAction(
    id: string
): Reply<{ outcome?: EnableOutcome }> {
    const me = await actor();
    const refused = await readAllowed(me.id);
    if (refused) return { error: refused };
    const result = await guard(async () =>
        analytics.enableStatements(await activityTarget(me.id, id), async (databaseId) => {
            // A database Polaris runs is restarted to load the library, which is
            // what the Deploy screen asks deploy.manage for, so this does too.
            const user = await requirePermission("deploy.manage");
            const { requireDatabaseAccess } = await import("@/lib/deploy-project-access");
            const access = await requireDatabaseAccess(databaseId, user.id, "databases.manage");
            const admin = await import("@/lib/database-ops/admin");
            await admin.setStatStatements(databaseId, access.ownerId, user.id, true);
            const { recordDeployAudit } = await import("@/lib/deploy-audit");
            await recordDeployAudit({
                actorId: user.id,
                action: "deploy.db.extension.install",
                targetType: "database",
                targetId: databaseId,
                metadata: { extension: "pg_stat_statements" }
            });
        })
    );
    return result.error ? { error: result.error } : { outcome: result.value };
}

/**
 * The servers this account has registered, for the tunnel picker.
 *
 * Name and address only: the form offers a server to tunnel through, and what
 * it signs in with stays on this side.
 */
export async function listTunnelServersAction(): Promise<{
    servers: { id: string; name: string; address: string }[];
}> {
    const me = await actor();
    // A first page only: the form asks whether there is any server to tunnel
    // through, and its picker reads the rest a page at a time.
    const page = await readServerOptions(me.id, { query: "", cursor: null, limit: 20, filter: {} });
    return {
        servers: page.items.map((host) => ({ id: host.id, name: host.name, address: host.address }))
    };
}

/** The engines a connection can be made for, for the form's picker. Server-side
 *  so the list cannot drift from what the drivers actually support. */
export async function engineOptionsAction(): Promise<{
    engines: { id: string; label: string; port: number }[];
}> {
    await actor();
    return {
        engines: core.DB_ENGINES.map((engine) => ({
            id: engine,
            label: core.DB_ENGINE_INFO[engine].label,
            port: core.DB_ENGINE_INFO[engine].port
        }))
    };
}
