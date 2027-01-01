/**
 * A database opened by somebody its owner shared it with.
 *
 * The owner's login opens it, so what that login can do beyond reading data is
 * what has to be kept from whoever borrows it. Everything is here, around the
 * driver, so no screen and no tool can forget a part of it:
 *
 * - nothing is written: the address is read-only and the writing methods are gone;
 * - the engine's own schemas, where accounts and their hashes live, are not there;
 * - a typed statement runs only when the login is a plain one. A read-only
 *   transaction does not stop a PostgreSQL superuser from reading the server's
 *   files or running a program with `COPY ... TO PROGRAM`, nor a MySQL login
 *   with FILE from reading them, so those logins browse tables and no more;
 * - MongoDB and Redis take the short list of commands that read data, since
 *   both have "reading" commands that answer with the server's configuration.
 */

import * as data from "./driver";

/** Said when the login behind a shared connection is too strong to lend to a statement. */
export const SHARED_LOGIN_TOO_STRONG =
    "This shared connection signs in with an administrator's login, so only its tables can be opened. Its owner can save it with a login that only reads to allow queries.";

/** Said for a command a shared connection does not run. */
export const SHARED_COMMAND_REFUSED = "A shared connection only runs commands that read its data.";

const NOT_THERE = "There is nothing here by that name.";

const SYSTEM_SCHEMAS = new Set(["information_schema", "performance_schema", "mysql", "sys"]);
const SYSTEM_MONGO = new Set(["admin", "config", "local"]);
const MONGO_READS = new Set(["find", "aggregate", "count", "distinct"]);
const REDIS_READS = new Set(
    (
        "GET MGET STRLEN GETRANGE EXISTS TYPE TTL PTTL SCAN DBSIZE PING " +
        "HGET HMGET HGETALL HKEYS HVALS HLEN HEXISTS HSCAN LRANGE LLEN LINDEX " +
        "SMEMBERS SCARD SISMEMBER SSCAN XRANGE XREVRANGE XLEN JSON.GET " +
        "ZRANGE ZRANGEBYSCORE ZREVRANGE ZCARD ZSCORE ZRANK ZCOUNT ZSCAN"
    ).split(" ")
);

/** The roles that reach past data on PostgreSQL: a superuser, and the built-in
 *  ones for the server's files and programs. */
const POSTGRES_LOGIN = `SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r
     WHERE (r.rolsuper OR r.rolname IN ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program'))
       AND pg_catalog.pg_has_role(session_user, r.oid, 'MEMBER')
) AS strong`;

/** Whether a schema or database is the engine's own rather than somebody's data. */
export function systemNamespace(engine: data.DataEngine, name: string): boolean {
    const lower = name.toLowerCase();
    if (engine === "mongo") return SYSTEM_MONGO.has(lower);
    if (engine === "redis") return false;
    return SYSTEM_SCHEMAS.has(lower) || (engine === "postgres" && lower.startsWith("pg_"));
}

/**
 * Whether every line of MySQL's `SHOW GRANTS` is about a database of somebody's
 * own. A privilege on everything (`*.*`), one on the engine's own databases, a
 * proxy and a role (whose reach the line does not say) all answer no. Pure.
 */
export function mysqlGrantsArePlain(lines: readonly string[]): boolean {
    return lines.length > 0 && lines.every(plainGrant);
}

function plainGrant(line: string): boolean {
    if (/^GRANT USAGE ON \*\.\*/i.test(line)) return true;
    if (/^GRANT PROXY\b/i.test(line)) return false;
    const on = / ON (?:TABLE |FUNCTION |PROCEDURE )?(?:`((?:[^`]|``)+)`|([^`.\s]+))\.\S/i.exec(line);
    const name = (on?.[1] ?? on?.[2] ?? "").replace(/\\/g, "").toLowerCase();
    // A name that starts with a wildcard may cover the engine's own databases.
    return name !== "" && !/^[*%_]/.test(name) && !SYSTEM_SCHEMAS.has(name);
}

/** Whether a MongoDB command is a plain read of one of the database's collections. Pure. */
export function mongoReads(command: string, database: string | null | undefined): boolean {
    if (!database || SYSTEM_MONGO.has(database.toLowerCase())) return false;
    let parsed: unknown;
    try {
        parsed = JSON.parse(command.trim());
    } catch {
        // Not a command at all: the driver says what one looks like.
        return true;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    const [name, target] = Object.entries(parsed)[0] ?? [];
    return (
        name !== undefined &&
        MONGO_READS.has(name.toLowerCase()) &&
        typeof target === "string" &&
        !target.toLowerCase().startsWith("system.") &&
        !("$db" in parsed)
    );
}

/** Whether every line of a Redis box is a command that reads keys. Pure. */
export function redisReads(command: string): boolean {
    return command
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .every((line) => REDIS_READS.has((line.split(/\s+/)[0] ?? "").toUpperCase()));
}

/** A driver as its borrower holds it. */
export function borrowed(address: data.DataAddress, driver: data.DataDriver): data.DataDriver {
    const { engine } = address;
    // Where the namespaces are the server's databases, a connection to one of
    // them was shared as that one.
    const only = engine === "postgres" || engine === "redis" ? null : address.database || null;
    let plain: Promise<boolean> | null = null;

    const visible = (name: string) =>
        !systemNamespace(engine, name) && (only === null || name === only);
    const inside = <T>(namespace: string | null, read: () => Promise<T>): Promise<T> =>
        namespace !== null && !visible(namespace)
            ? Promise.reject(new data.DataRequestError(NOT_THERE))
            : read();

    /** Asked once per session; a login that cannot be read counts as a strong one. */
    const plainLogin = (): Promise<boolean> => {
        plain ??= (async () => {
            if (engine === "postgres") {
                const answer = await driver.run(POSTGRES_LOGIN);
                return answer[0]?.rows[0]?.[0] === false;
            }
            const answer = await driver.run("SHOW GRANTS");
            return mysqlGrantsArePlain((answer[0]?.rows ?? []).map((row) => String(row[0] ?? "")));
        })().catch(() => {
            plain = null;
            return false;
        });
        return plain;
    };

    const requireReadable = async (statement: string): Promise<void> => {
        const refused =
            (engine === "mongo" && !mongoReads(statement, address.database)) ||
            (engine === "redis" && !redisReads(statement));
        if (refused) throw new data.DataRequestError(SHARED_COMMAND_REFUSED);
        if (driver.shape === "sql" && !(await plainLogin()))
            throw new data.DataRequestError(SHARED_LOGIN_TOO_STRONG);
    };

    return {
        shape: driver.shape,
        version: () => driver.version(),
        namespaces: async () => (await driver.namespaces()).filter((entry) => visible(entry.name)),
        relations: (namespace) => inside(namespace, () => driver.relations(namespace)),
        columns: (namespace, relation) =>
            inside(namespace, () => driver.columns(namespace, relation)),
        rows: (namespace, relation, query) =>
            inside(namespace, () => driver.rows(namespace, relation, query)),
        ...(driver.value ? { value: driver.value.bind(driver) } : {}),
        async run(statement) {
            await requireReadable(statement);
            return driver.run(statement);
        },
        close: () => driver.close()
    };
}
