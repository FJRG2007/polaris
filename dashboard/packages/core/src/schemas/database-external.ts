/**
 * Copying a database Polaris does not run: out of it, and back into it.
 *
 * The engine's own tools do both, run in a container of the engine's image that
 * exists for that one job. What is built here is which image that is and what is
 * run in it. The database is somebody else's server, so two things differ from
 * one Polaris runs (`database-maintenance`):
 *
 * - Its certificate is checked exactly the way the saved connection checks it.
 *   What a tool cannot check is refused rather than let through unchecked.
 * - The account is usually not an administrator, so nothing here drops or
 *   creates the database itself: the contents are replaced inside it.
 *
 * Pure: every value reaches the shell as an argument, never as part of a script.
 */

import { mongoLoad, strictPipe, type MaintenanceCommand } from "./database-maintenance.js";

export type ClientEngine = "postgres" | "mysql" | "mariadb" | "mongo" | "redis";

/** The tools a copy is made with: the engine they speak to and their image. */
export interface ClientTools {
    readonly engine: ClientEngine;
    readonly image: string;
    /** `17`, `8.4`, `10.11`: what the server said it is. */
    readonly version: string;
}

/**
 * The tools matching the server, from what it says its version is.
 *
 * The same release rather than the newest: an older `pg_dump` refuses a newer
 * server, and a newer one writes settings an older server does not know when the
 * copy is put back. MariaDB answers as MySQL to a MySQL client, so what it says
 * decides, not what the connection was saved as.
 */
export function clientTools(engine: ClientEngine, said: string): ClientTools | null {
    const found = /(\d{1,3})\.(\d{1,3})/.exec(said);
    if (engine === "postgres") {
        // `PostgreSQL 17.2 (Debian ...)`, `PostgreSQL 18beta1`, `PostgreSQL 9.6.24`.
        const major = /PostgreSQL (\d{1,3})(?:\.(\d{1,3}))?/i.exec(said);
        if (!major) return null;
        const version = Number(major[1]) >= 10 ? major[1]! : `${major[1]}.${major[2] ?? "6"}`;
        return { engine, version, image: `postgres:${version}` };
    }
    if (!found) return null;
    const version = `${found[1]}.${found[2]}`;
    if (engine === "mysql" || engine === "mariadb") {
        if (/mariadb/i.test(said) || engine === "mariadb") {
            // Old MariaDB servers say `5.5.5-10.11.6-MariaDB` to be let in by
            // clients that expect MySQL.
            const real = /^5\.5\.5-(\d{1,3}\.\d{1,3})/.exec(said)?.[1] ?? version;
            return { engine: "mariadb", version: real, image: `mariadb:${real}` };
        }
        return { engine: "mysql", version, image: `mysql:${version}` };
    }
    if (engine === "mongo") return { engine, version, image: `mongo:${version}` };
    // Redis' own snapshot is asked for over the replication protocol, which any
    // newer client speaks; the server's exact release is not needed.
    return { engine, version, image: "redis:8" };
}

/** How the connection is encrypted, with its certificates as files the tools
 *  can read. */
export interface ClientTls {
    readonly mode: "disable" | "require" | "verify-ca" | "verify-full";
    readonly ca: string | null;
    readonly cert: string | null;
    readonly key: string | null;
}

/** A database somewhere else, as the tools are pointed at it. */
export interface ClientTarget {
    readonly engine: ClientEngine;
    readonly host: string;
    readonly port: number;
    readonly database: string;
    readonly username: string;
    readonly password: string;
    /** MongoDB: the database the account signs in against. */
    readonly authSource: string;
    readonly tls: ClientTls;
}

/** Why these tools cannot copy this one, or null. */
export function clientRefusal(target: Pick<ClientTarget, "engine" | "tls">): string | null {
    // redis-cli checks who signed the certificate and never whose name is on it.
    if (target.engine === "redis" && target.tls.mode === "verify-full")
        return "Redis can only be copied when the connection checks who signed the certificate, not the name on it. Change that in the connection's settings.";
    return null;
}

/** Files a copy is written to and read from, one compressed file per engine. */
export function clientExtension(engine: ClientEngine): string {
    if (engine === "redis") return "rdb";
    return engine === "mongo" ? "archive.gz" : "sql.gz";
}

function env(values: Readonly<Record<string, string>>, argv: readonly string[]): string[] {
    return ["env", ...Object.entries(values).map(([key, value]) => `${key}=${value}`), ...argv];
}

function postgresEnv(target: ClientTarget): Record<string, string> {
    return {
        PGPASSWORD: target.password,
        PGCONNECT_TIMEOUT: "30",
        PGSSLMODE: target.tls.mode,
        ...(target.tls.ca ? { PGSSLROOTCERT: target.tls.ca } : {}),
        ...(target.tls.cert && target.tls.key
            ? { PGSSLCERT: target.tls.cert, PGSSLKEY: target.tls.key }
            : {})
    };
}

/** MySQL's and MariaDB's options for how the connection is encrypted. */
function mysqlTls(target: ClientTarget): string[] {
    const { mode, ca, cert, key } = target.tls;
    const files = [
        ...(ca ? [`--ssl-ca=${ca}`] : []),
        ...(cert && key ? [`--ssl-cert=${cert}`, `--ssl-key=${key}`] : [])
    ];
    if (target.engine === "mariadb") {
        if (mode === "disable") return ["--skip-ssl"];
        // MariaDB has no "signed by this authority, whatever its name": it is
        // checked in full instead, which is the stricter of the two.
        return mode === "require"
            ? ["--ssl", "--skip-ssl-verify-server-cert", ...files]
            : ["--ssl", "--ssl-verify-server-cert", ...files];
    }
    if (mode === "disable") return ["--ssl-mode=DISABLED", "--get-server-public-key"];
    const named = { require: "REQUIRED", "verify-ca": "VERIFY_CA", "verify-full": "VERIFY_IDENTITY" };
    return [`--ssl-mode=${named[mode]}`, ...files];
}

function mysqlLogin(target: ClientTarget): string[] {
    return ["-h", target.host, "-P", String(target.port), "-u", target.username, ...mysqlTls(target)];
}

function mongoLogin(target: ClientTarget): string[] {
    const { mode, ca, cert } = target.tls;
    return [
        `--host=${target.host}`,
        `--port=${target.port}`,
        ...(target.username
            ? [
                  `--username=${target.username}`,
                  `--password=${target.password}`,
                  `--authenticationDatabase=${target.authSource || "admin"}`
              ]
            : []),
        ...(mode === "disable" ? [] : ["--ssl"]),
        // Leaving the name out also leaves the authority out in these tools, so
        // anything asked to be checked is checked in full.
        ...(mode === "require" ? ["--sslAllowInvalidCertificates"] : []),
        ...(ca ? [`--sslCAFile=${ca}`] : []),
        // One file holding the certificate and its key.
        ...(cert ? [`--sslPEMKeyFile=${cert}`] : [])
    ];
}

/** The same connection for MongoDB's shell, which names its encryption options otherwise. */
function mongoShellLogin(target: ClientTarget): string[] {
    const { mode, ca, cert } = target.tls;
    return [
        ...mongoLogin(target).filter((one) => !one.startsWith("--ssl")),
        ...(mode === "disable" ? [] : ["--tls"]),
        ...(mode === "require" ? ["--tlsAllowInvalidCertificates"] : []),
        ...(ca ? [`--tlsCAFile=${ca}`] : []),
        ...(cert ? [`--tlsCertificateKeyFile=${cert}`] : [])
    ];
}

/** Write the database out, whole and compressed, to `file`. */
export function clientDump(target: ClientTarget, file: string): MaintenanceCommand {
    const describe = "Copying the data out";
    if (target.engine === "postgres") {
        return {
            describe,
            argv: env(postgresEnv(target), [
                "sh",
                "-c",
                strictPipe(
                    'pg_dump --no-owner --no-acl -h "$1" -p "$2" -U "$3" -d "$4"',
                    'gzip > "$5"',
                    "$5.failed"
                ),
                "polaris",
                target.host,
                String(target.port),
                target.username,
                target.database,
                file
            ])
        };
    }
    if (target.engine === "mysql" || target.engine === "mariadb") {
        const mysql = target.engine === "mysql";
        const tool = mysql ? "mysqldump" : "mariadb-dump";
        return {
            describe,
            argv: env({ MYSQL_PWD: target.password }, [
                "sh",
                "-c",
                strictPipe(
                    // Tablespaces need a server-wide right an application's account
                    // does not have, and mean nothing on another server.
                    `(d="$2"; shift 2; ${tool} "$@" --single-transaction --quick --routines --triggers --no-tablespaces${mysql ? " --set-gtid-purged=OFF" : ""} "$d")`,
                    'gzip > "$1"',
                    "$1.failed"
                ),
                "polaris",
                file,
                target.database,
                ...mysqlLogin(target)
            ])
        };
    }
    if (target.engine === "mongo") {
        return {
            describe,
            argv: [
                "mongodump",
                ...mongoLogin(target),
                `--db=${target.database}`,
                `--archive=${file}`,
                "--gzip"
            ]
        };
    }
    const { mode, ca, cert, key } = target.tls;
    return {
        describe,
        argv: env(target.password ? { REDISCLI_AUTH: target.password } : {}, [
            "redis-cli",
            "-h",
            target.host,
            "-p",
            String(target.port),
            ...(target.username && target.username !== "default"
                ? ["--user", target.username]
                : []),
            ...(mode === "disable" ? [] : ["--tls"]),
            ...(mode === "require" ? ["--insecure"] : []),
            ...(ca ? ["--cacert", ca] : []),
            ...(cert && key ? ["--cert", cert, "--key", key] : []),
            "--rdb",
            file
        ])
    };
}

/**
 * Empty a PostgreSQL database of everything a dump of it writes, without
 * touching what its extensions own or the database itself.
 *
 * A schema nothing else needs goes whole. `public`, and any schema an extension
 * lives in, is emptied piece by piece, since those outlive the copy.
 */
export const POSTGRES_WIPE = `SET LOCAL lock_timeout = '60s';
SET LOCAL client_min_messages = warning;
DO $polaris$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.pubname AS name FROM pg_publication p LOOP
    EXECUTE format('DROP PUBLICATION IF EXISTS %I', r.name);
  END LOOP;
  FOR r IN SELECT n.nspname AS name FROM pg_namespace n
    WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'public')
      AND NOT EXISTS (SELECT 1 FROM pg_extension e WHERE e.extnamespace = n.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('DROP SCHEMA IF EXISTS %I CASCADE', r.name);
  END LOOP;
  FOR r IN SELECT n.nspname AS space, c.relname AS name,
      CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY c.relkind = 'S'
  LOOP
    EXECUTE format('DROP %s IF EXISTS %I.%I CASCADE', r.kind, r.space, r.name);
  END LOOP;
  FOR r IN SELECT n.nspname AS space, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args,
      CASE WHEN current_setting('server_version_num')::int >= 110000 THEN 'ROUTINE' ELSE 'FUNCTION' END AS kind
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('DROP %s IF EXISTS %I.%I(%s) CASCADE', r.kind, r.space, r.name, r.args);
  END LOOP;
  FOR r IN SELECT n.nspname AS space, t.typname AS name, CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END AS kind
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid
    WHERE (t.typtype IN ('d', 'e', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('DROP %s IF EXISTS %I.%I CASCADE', r.kind, r.space, r.name);
  END LOOP;
  PERFORM lo_unlink(m.oid) FROM pg_largeobject_metadata m;
END
$polaris$;`;

/**
 * Turns a dump into one transaction that only ever lands whole.
 *
 * It ends in COMMIT when the dump's own last line was reached, and in an error
 * when it was not, so a copy cut short rolls everything back. An extension's
 * comment is left out because only its owner may write one, and it is not
 * somebody's data. Large objects come wrapped in a transaction of their own,
 * whose COMMIT would end this one half way, so that wrapping is taken off - and
 * only that: a procedure's body may say COMMIT too. Nothing between COPY and its
 * closing line is looked at.
 */
const POSTGRES_WHOLE = [
    "/^COPY .* FROM stdin;$/ { inside = 1 }",
    "/^\\\\\\.$/ { inside = 0 }",
    "!inside && /^-- PostgreSQL database dump complete/ { whole = 1 }",
    "!inside && /^COMMENT ON EXTENSION / { next }",
    'held != "" && /^$/ { held = held "\\n"; next }',
    'held != "" { if (/^SELECT pg_catalog\\.lo_open/) blobs = 1; else print held; held = "" }',
    "!inside && /^BEGIN;$/ { held = $0; next }",
    "blobs && /^COMMIT;$/ { blobs = 0; next }",
    "{ print }",
    'END { if (inside) print "\\\\."; print whole ? "COMMIT;" : "DO $$BEGIN RAISE EXCEPTION \'The copy is not whole\'; END$$;" }'
].join("\n");

/**
 * Everything in the MySQL database, as the statements that drop it. Tables go
 * last: a view or a routine an administrator made can refuse to be dropped by
 * the connection's account, and then every row is still there.
 */
const MYSQL_WIPE = [
    "SELECT CONCAT('DROP VIEW IF EXISTS `', REPLACE(TABLE_NAME, '`', '``'), '`;') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'VIEW'",
    "SELECT CONCAT('DROP ', ROUTINE_TYPE, ' IF EXISTS `', REPLACE(ROUTINE_NAME, '`', '``'), '`;') FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()",
    "SELECT CONCAT('DROP TABLE IF EXISTS `', REPLACE(TABLE_NAME, '`', '``'), '`;') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE <> 'VIEW'"
].join("; ");

/**
 * Who a view, a routine or a trigger runs as is an account of the server the
 * copy came from. Without it, it is the account that loads the copy. Rows are
 * passed through untouched: an INSERT is one line or one line per row, and ends
 * with the first line that ends in a semicolon.
 */
const MYSQL_OWNERLESS = [
    "/^INSERT INTO / { rows = 1 }",
    "rows { print; if (/;$/) rows = 0; next }",
    // Only clients of the vendor that wrote it understand this first line.
    "/^\\/\\*M?!999999/ { next }",
    '{ gsub(/DEFINER=`[^`]*`@`[^`]*`/, ""); print }'
].join("\n");

/**
 * Replace what the database holds with a copy.
 *
 * PostgreSQL does it in one transaction, so it either happens whole or not at
 * all. MySQL and MongoDB have no such thing: the copy is checked to be complete
 * before anything is removed, and what was there is in the safety copy the
 * caller took. Redis reads a snapshot only when it starts, which is not possible
 * on a server somebody else runs.
 */
export function clientRestore(
    target: ClientTarget,
    file: string,
    sourceDatabase: string = target.database
): MaintenanceCommand[] {
    const describe = "Loading the copy";
    if (target.engine === "postgres") {
        return [
            {
                describe: "Checking the copy is whole",
                argv: ["gunzip", "-t", file]
            },
            {
                describe,
                argv: env(postgresEnv(target), [
                    "sh",
                    "-c",
                    strictPipe(
                        '{ echo "BEGIN;"; printf "%s\\n" "$6"; gunzip -c "$5" | LC_ALL=C awk "$7"; }',
                        'psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=terse -q -o /dev/null -h "$1" -p "$2" -U "$3" -d "$4"',
                        "$5.failed"
                    ),
                    "polaris",
                    target.host,
                    String(target.port),
                    target.username,
                    target.database,
                    file,
                    POSTGRES_WIPE,
                    POSTGRES_WHOLE
                ])
            }
        ];
    }
    if (target.engine === "mysql" || target.engine === "mariadb") {
        const client = target.engine;
        return [
            {
                describe: "Checking the copy is whole",
                argv: [
                    "sh",
                    "-c",
                    'gunzip -t "$1" && gunzip -c "$1" | tail -n 5 | grep -q "^-- Dump completed" || { echo "The copy is not whole"; exit 1; }',
                    "polaris",
                    file
                ]
            },
            {
                describe: "Removing the current contents",
                argv: env({ MYSQL_PWD: target.password }, [
                    "sh",
                    "-c",
                    strictPipe(
                        `(q="$2"; d="$3"; shift 3; echo "SET FOREIGN_KEY_CHECKS=0;"; ${client} "$@" -N -r -D "$d" -e "$q")`,
                        `(d="$3"; shift 3; ${client} "$@" -D "$d")`,
                        "$1.failed"
                    ),
                    "polaris",
                    file,
                    MYSQL_WIPE,
                    target.database,
                    ...mysqlLogin(target)
                ])
            },
            {
                describe,
                argv: env({ MYSQL_PWD: target.password }, [
                    "sh",
                    "-c",
                    strictPipe(
                        'gunzip -c "$1" | LC_ALL=C awk "$3"',
                        `(d="$2"; shift 3; ${client} "$@" -D "$d")`,
                        "$1.failed"
                    ),
                    "polaris",
                    file,
                    target.database,
                    MYSQL_OWNERLESS,
                    ...mysqlLogin(target)
                ])
            }
        ];
    }
    if (target.engine === "mongo") {
        const common = [`--archive=${file}`, "--gzip", "--drop", `--nsInclude=${sourceDatabase}.*`];
        const renamed =
            sourceDatabase === target.database
                ? []
                : [`--nsFrom=${sourceDatabase}.*`, `--nsTo=${target.database}.*`];
        return [
            { describe: "Checking the copy is whole", argv: ["gunzip", "-t", file] },
            {
                describe,
                argv: mongoLoad(
                    mongoShellLogin(target),
                    ["mongorestore", ...mongoLogin(target), ...common, ...renamed],
                    target.database
                )
            }
        ];
    }
    return [];
}
