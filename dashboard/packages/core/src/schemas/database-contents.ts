/**
 * What a database holds, counted right after a copy was put back into it: the names
 * and how many rows each has. A count that would take too long is left out rather than
 * guessed, since "0 rows" on a table that has millions is worse than no figure.
 */

import type { MaintenanceCommand } from "./database-maintenance.js";

export interface ContentsTarget {
    readonly engine: "postgres" | "mysql" | "mariadb" | "mongo" | "redis";
    readonly database: string;
    readonly adminUser: string;
    readonly adminPassword: string;
    /** MongoDB only: a replica set as a seed list. */
    readonly seeds?: string;
}

export interface NamedCount {
    readonly name: string;
    /** Null when it was not counted. */
    readonly rows: number | null;
}

/** How long counting may take before the names alone are given. */
const COUNT_SECONDS = 20;
/** Tables counted one by one; a database with more says only their names. */
const COUNT_MOST = 300;

/** The names, and the counts where the engine keeps them. One `name<TAB>rows` per line. */
export function contentsCommand(target: ContentsTarget): MaintenanceCommand {
    const describe = "Checking what came back";
    if (target.engine === "postgres")
        return {
            argv: [
                "env",
                `PGPASSWORD=${target.adminPassword}`,
                "psql",
                "-At",
                "-F",
                "\t",
                "-U",
                target.adminUser,
                "-d",
                target.database,
                "-c",
                // Kept live by every load, so exact just after one, and free to read.
                "SELECT CASE WHEN schemaname = 'public' THEN relname ELSE schemaname || '.' || relname END, n_live_tup FROM pg_stat_user_tables ORDER BY 1"
            ],
            describe
        };
    if (target.engine === "mysql" || target.engine === "mariadb")
        return {
            argv: [
                target.engine,
                "-uroot",
                `-p${target.adminPassword}`,
                "-N",
                "-B",
                target.database,
                "-e",
                "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY 1"
            ],
            describe
        };
    if (target.engine === "redis")
        return {
            argv: [
                "env",
                `REDISCLI_AUTH=${target.adminPassword}`,
                "sh",
                "-c",
                'printf "keys\\t"; redis-cli --raw DBSIZE'
            ],
            describe
        };
    return {
        argv: [
            "mongosh",
            "--quiet",
            ...(target.seeds ? [`--host=${target.seeds}`] : []),
            "-u",
            target.adminUser,
            "-p",
            target.adminPassword,
            "--authenticationDatabase",
            "admin",
            "--eval",
            `const target = db.getSiblingDB(${JSON.stringify(target.database)}); target.getCollectionNames().sort().forEach((name) => print(name + "\\t" + target.getCollection(name).estimatedDocumentCount()));`
        ],
        describe
    };
}

/** MySQL and MariaDB only estimate how many rows a table has, and just after a load the
 *  estimate can be zero: they are counted for real, within a time limit. Null when there
 *  is nothing to count this way. */
export function countRowsCommand(
    target: ContentsTarget,
    tables: readonly string[]
): MaintenanceCommand | null {
    if (target.engine !== "mysql" && target.engine !== "mariadb") return null;
    if (tables.length === 0 || tables.length > COUNT_MOST) return null;
    const each = tables.map(
        (table, at) => `SELECT ${at}, COUNT(*) FROM \`${table.replace(/`/g, "``")}\``
    );
    const limit =
        target.engine === "mariadb"
            ? `SET SESSION max_statement_time=${COUNT_SECONDS};`
            : `SET SESSION max_execution_time=${COUNT_SECONDS * 1000};`;
    return {
        argv: [
            target.engine,
            "-uroot",
            `-p${target.adminPassword}`,
            "-N",
            "-B",
            target.database,
            "-e",
            `${limit} ${each.join(" UNION ALL ")}`
        ],
        describe: "Counting the rows"
    };
}

const LINE = /^(.+?)(?:\t(\d+))?$/;

/** What `contentsCommand` printed, without the password warning MySQL adds of its own. */
export function parseContents(output: string): NamedCount[] {
    return output.split(/\r?\n/).flatMap((line) => {
        const found = LINE.exec(line);
        if (!found?.[1]?.trim() || /^(mysql|mariadb): \[Warning\]/.test(line)) return [];
        return [{ name: found[1], rows: found[2] === undefined ? null : Number(found[2]) }];
    });
}

/** The names again, with what `countRowsCommand` printed for them. */
export function withCounts(tables: readonly NamedCount[], output: string): NamedCount[] {
    const counts = new Map(
        [...output.matchAll(/^(\d+)\t(\d+)\r?$/gm)].map((line) => [Number(line[1]), Number(line[2])])
    );
    return tables.map((table, at) => ({ name: table.name, rows: counts.get(at) ?? null }));
}
