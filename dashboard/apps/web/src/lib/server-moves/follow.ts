/**
 * A PostgreSQL database moved by following it: the new server takes a copy of the
 * running one and then every change as it is written, so what is left at the switch is
 * stopping one and opening the other, whatever the size.
 *
 * The old one keeps no replication slot. A slot would hold every change for a new
 * server that went away until the old server's disk was full; without one, a copy that
 * falls too far behind is given up on, and the files are carried instead.
 *
 * Server-only.
 */

import * as plan from "./plan";
import * as hooks from "./hooks";
import * as moves from "./service";
import * as paths from "@/lib/private-paths/service";
import { lastLine, type InstanceContext } from "@/lib/database-ops/ops";
import type { ComposeSpec, ComposeSpecVolume, RuntimePorts } from "@polaris/deploy";

/** The most it may be behind when the old one is stopped: a moment of any network. */
const CLOSE_ENOUGH_BYTES = 16 * 1024 * 1024;
/** How long a copy that is not getting anywhere is waited for. */
const STALLED_MS = 10 * 60_000;
const LOOK_EVERY_MS = 3_000;
/** How long the last changes may take to arrive once the old one has stopped. */
const LAST_CHANGES_MS = 60_000;
const POSTGRES_PORT = 5432;
const FOLLOWER = "polaris_move";
/** Ends the line that lets it be followed, so that line alone is taken away. */
const RULE_MARK = "# polaris-move";

/** The seams a test replaces. */
export const followClock = {
    now: () => Date.now(),
    wait: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
};

export interface Following {
    readonly databaseId: string;
    readonly image: string;
    /** The compose project it runs as on the new server, and the volume it fills there. */
    readonly project: string;
    readonly volume: string;
    readonly mountPath: string;
    /** What the server is started with. */
    readonly command: readonly string[];
    readonly context: InstanceContext;
}

export const followerName = (moveId: string) => `${plan.helperName(moveId, "to")}-live`;

async function sql(
    ports: RuntimePorts,
    container: string,
    username: string,
    database: string,
    query: string
): Promise<string> {
    const said = await ports.runIn(container, [
        "env",
        // As a variable: a name with an equals sign would be read as a connection string.
        `PGDATABASE=${database}`,
        "psql",
        "-X",
        "-U",
        username,
        "-Atq",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        query
    ]);
    if (said.code !== 0) throw new Error(lastLine(said.output) || "psql failed");
    return said.output.trim();
}

const askOld = (following: Following, ports: RuntimePorts, query: string, database?: string) =>
    sql(
        ports,
        following.context.container,
        following.context.admin.username,
        database ?? following.context.admin.database,
        query
    );

const askNew = (following: Following, row: hooks.MoveRow, ports: RuntimePorts, query: string) =>
    sql(
        ports,
        followerName(row.id),
        following.context.admin.username,
        following.context.admin.database,
        query
    );

/**
 * Whether following would carry everything. Tables that are not logged would arrive
 * empty, and slots and folders outside the data folder would not arrive at all, so a
 * database with any of them has its files carried instead.
 */
export async function canFollow(following: Following, from: RuntimePorts): Promise<boolean> {
    const ready = await askOld(
        following,
        from,
        [
            "SELECT current_setting('server_version_num')::int >= 120000",
            "AND current_setting('wal_level') <> 'minimal'",
            "AND NOT pg_is_in_recovery()",
            "AND (SELECT rolsuper OR rolreplication FROM pg_roles WHERE rolname = current_user)",
            "AND current_setting('max_wal_senders')::int - (SELECT count(*) FROM pg_stat_replication) >= 3",
            "AND NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE NOT temporary)",
            "AND NOT EXISTS (SELECT 1 FROM pg_tablespace WHERE spcname NOT IN ('pg_default', 'pg_global'))"
        ].join(" ")
    );
    if (ready !== "t") return false;
    const databases = await askOld(
        following,
        from,
        "SELECT datname FROM pg_database WHERE datallowconn AND datname <> 'template1'"
    );
    for (const name of databases.split("\n").filter(Boolean)) {
        const unlogged = await askOld(
            following,
            from,
            "SELECT count(*) FROM pg_class WHERE relpersistence = 'u'",
            name
        );
        if (unlogged !== "0") return false;
    }
    return true;
}

/** Let the new server follow it, with the database's own password. */
async function allowFollowing(following: Following, from: RuntimePorts): Promise<void> {
    const file = await askOld(following, from, "SHOW hba_file");
    const user = following.context.admin.username.replace(/"/g, '""');
    // `md5` takes a password kept either way; an older instance keeps the older kind.
    const said = await from.runIn(following.context.container, [
        "sh",
        "-c",
        'grep -qF "$3" "$1" || printf "\\n%s %s\\n" "$2" "$3" >> "$1"',
        "polaris",
        file,
        `host replication "${user}" all md5`,
        RULE_MARK
    ]);
    if (said.code !== 0) throw new Error(lastLine(said.output) || "the rule was not written");
    await askOld(following, from, "SELECT pg_reload_conf()");
}

/** Take that permission away again. Written over rather than replaced, so the file keeps
 *  its owner. */
async function forbidFollowing(
    ports: RuntimePorts,
    container: string,
    ask: (query: string) => Promise<string>
): Promise<void> {
    const file = await ask("SHOW hba_file");
    const said = await ports.runIn(container, [
        "sh",
        "-c",
        'if grep -qF "$2" "$1"; then grep -vF "$2" "$1" > /tmp/hba && [ -s /tmp/hba ] && cat /tmp/hba > "$1"; rm -f /tmp/hba; fi',
        "polaris",
        file,
        RULE_MARK
    ]);
    if (said.code !== 0) throw new Error(lastLine(said.output) || "the rule was not removed");
    await ask("SELECT pg_reload_conf()");
}

/** The old one is the database again, or its files are carried: nobody follows it. */
export async function stopBeingFollowed(following: Following, from: RuntimePorts): Promise<void> {
    await forbidFollowing(from, following.context.container, (query) =>
        askOld(following, from, query)
    ).catch((error: unknown) =>
        console.warn("polaris: a moved database still lets itself be followed:", words(error))
    );
}

/**
 * What runs on the new server until the switch. It copies once: started again after
 * that, by the engine or by Polaris, it goes on following from where it was.
 */
export function followerSpec(
    row: { readonly id: string },
    following: Following,
    way: { readonly host: string; readonly network: string }
): ComposeSpec {
    const script = [
        'if [ ! -f "$PGDATA/polaris-following" ]; then',
        "df -Pk \"$FOLLOW_ROOT\" | awk 'NR==2 {print $4}' > /tmp/free;",
        'find "$FOLLOW_ROOT" -mindepth 1 -delete && mkdir -p "$PGDATA"',
        '&& chown -R postgres:postgres "$FOLLOW_ROOT" && chmod 700 "$PGDATA"',
        '&& "$(command -v gosu || command -v su-exec)" postgres pg_basebackup',
        '-h "$FOLLOW_HOST" -p "$FOLLOW_PORT" -U "$FOLLOW_USER" -D "$PGDATA" -R -X stream -c fast',
        '&& touch "$PGDATA/polaris-following" || exit 1; fi;',
        'unset PGPASSWORD; exec docker-entrypoint.sh "$@"'
    ].join(" ");
    return {
        project: following.project,
        services: [
            {
                name: followerName(row.id),
                image: following.image,
                pullPolicy: "missing",
                entrypoint: ["/bin/sh", "-c"],
                command: [script, "polaris", ...following.command],
                env: {
                    PGPASSWORD: following.context.admin.password,
                    // The name the old one lists it under.
                    PGAPPNAME: FOLLOWER,
                    FOLLOW_HOST: way.host,
                    FOLLOW_PORT: String(POSTGRES_PORT),
                    FOLLOW_USER: following.context.admin.username,
                    FOLLOW_ROOT: following.mountPath
                },
                ports: [],
                volumes: [
                    { kind: "volume", source: following.volume, target: following.mountPath }
                ],
                labels: { "polaris.server-move": "true" },
                networks: [way.network],
                restart: "on-failure:3"
            }
        ],
        volumes: [following.volume],
        networks: [way.network]
    };
}

interface Standing {
    /** What is still to arrive, or null while it is not following yet. */
    readonly behind: number | null;
    readonly copied: number;
    readonly total: number;
}

/** How far the new one is, as the old one sees it. */
async function standing(following: Following, from: RuntimePorts): Promise<Standing> {
    const said = await askOld(
        following,
        from,
        [
            "SELECT coalesce((SELECT pg_wal_lsn_diff(pg_current_wal_flush_lsn(), replay_lsn)",
            `FROM pg_stat_replication WHERE application_name = '${FOLLOWER}' AND state = 'streaming'`,
            "ORDER BY replay_lsn DESC NULLS LAST LIMIT 1)::bigint::text, '-')"
        ].join(" ")
    );
    if (/^-?\d+$/.test(said)) return { behind: Math.max(0, Number(said)), copied: 0, total: 0 };
    const progress = await askOld(
        following,
        from,
        "SELECT backup_streamed || ' ' || coalesce(backup_total, 0) FROM pg_stat_progress_basebackup LIMIT 1"
        // A version from before that view copies without saying how far it is.
    ).catch(() => "");
    const [copied = 0, total = 0] = progress.split(" ").map(Number);
    return { behind: null, copied, total };
}

/**
 * Have the new server copy it and follow it. Resolves whether it does; anything that
 * stops it leaves the old one as it was, to have its files carried.
 */
export async function follow(
    held: moves.Held,
    row: hooks.MoveRow,
    following: Following
): Promise<boolean> {
    try {
        return await moves.withBoth(row, async (from, to) => {
            if (!(await canFollow(following, from))) return false;
            const needed = Number(
                await askOld(
                    following,
                    from,
                    "SELECT sum(pg_database_size(oid))::bigint FROM pg_database"
                )
            );
            await allowFollowing(following, from);
            const way = await paths.openWay({
                service: { kind: "database", id: following.databaseId },
                ownerId: row.ownerId,
                fromTargetId: row.fromTargetId,
                atTargetId: row.toTargetId,
                port: POSTGRES_PORT
            });
            await to.composeUp(followerSpec(row, following, way));
            await enoughRoom(row, to, needed);
            return untilItFollows(held, row, following, from, to, needed);
        });
    } catch (error) {
        if (error instanceof moves.MoveFailed || error instanceof moves.LeaseLost) throw error;
        console.warn(`polaris: database move ${row.id} cannot follow the original:`, words(error));
        return false;
    }
}

async function enoughRoom(row: hooks.MoveRow, to: RuntimePorts, needed: number): Promise<void> {
    const said = await to
        .runIn(followerName(row.id), ["cat", "/tmp/free"])
        .catch(() => ({ code: 1, output: "" }));
    const free = said.code === 0 ? Number(said.output.trim()) * 1024 : Number.NaN;
    if (Number.isFinite(free) && free > 0 && free < needed)
        throw new moves.MoveFailed({ code: "no-space", neededBytes: needed, freeBytes: free });
}

async function untilItFollows(
    held: moves.Held,
    row: hooks.MoveRow,
    following: Following,
    from: RuntimePorts,
    to: RuntimePorts,
    size: number
): Promise<boolean> {
    let best = -1;
    let movedOn = followClock.now();
    for (;;) {
        const now = await standing(following, from);
        if (now.behind !== null && now.behind <= CLOSE_ENOUGH_BYTES) return true;
        // Following but behind counts from the other end: less is further.
        const reached = now.behind === null ? now.copied : Number.MAX_SAFE_INTEGER - now.behind;
        if (reached > best) {
            best = reached;
            movedOn = followClock.now();
            await moves.save(held, {
                copiedBytes: BigInt(now.behind === null ? now.copied : size),
                totalBytes: BigInt(Math.max(now.total, size))
            });
        } else if (followClock.now() - movedOn > STALLED_MS) {
            const said = await to
                .inspect(followerName(row.id))
                .then((seen) => JSON.stringify((seen as { State?: unknown } | null)?.State ?? null))
                .catch(words);
            console.warn(`polaris: database move ${row.id} stopped getting further:`, said);
            return false;
        }
        await followClock.wait(LOOK_EVERY_MS);
    }
}

/** Whether the switch can count on it: it is close behind, and nothing it would not
 *  carry has appeared since. */
export async function isClose(row: hooks.MoveRow, following: Following): Promise<boolean> {
    try {
        return await moves.withBoth(row, async (from) => {
            if (!(await canFollow(following, from))) return false;
            const { behind } = await standing(following, from);
            return behind !== null && behind <= CLOSE_ENOUGH_BYTES;
        });
    } catch (error) {
        console.warn(`polaris: database move ${row.id} lost its copy:`, words(error));
        return false;
    }
}

/** A container beside the old one that reads its files once it has stopped. Started
 *  before that, so nothing is waited for afterwards. */
export async function startReader(
    row: hooks.MoveRow,
    following: Following,
    from: RuntimePorts,
    volume: Omit<ComposeSpecVolume, "target">
): Promise<void> {
    const name = plan.helperName(row.id, "from");
    await from.composeUp({
        project: name,
        services: [
            {
                name,
                image: following.image,
                pullPolicy: "missing",
                entrypoint: ["/bin/sh", "-c"],
                command: ["trap 'exit 0' TERM; while :; do sleep 3600 & wait; done"],
                env: { LC_ALL: "C" },
                ports: [],
                volumes: [{ ...volume, target: following.mountPath }],
                labels: { "polaris.server-move": "true" },
                networks: [],
                restart: "no"
            }
        ],
        volumes: [],
        networks: [],
        externalVolumes: [volume.source]
    });
}

/** Where a stopped database ended, or null when it did not stop cleanly. */
export function lastCheckpoint(controlData: string): string | null {
    if (!/^Database cluster state:\s+shut down\s*$/m.test(controlData)) return null;
    return /^Latest checkpoint location:\s+([0-9A-F]+\/[0-9A-F]+)\s*$/m.exec(controlData)?.[1] ?? null;
}

/**
 * The old one has stopped. Make sure the new one has everything it ever wrote, then
 * make it a database of its own and stop it, for its deploy to start. Its files are
 * then exactly what a deploy expects to find.
 */
export async function finishFollowing(
    row: hooks.MoveRow,
    following: Following,
    from: RuntimePorts,
    to: RuntimePorts,
    graceSeconds: number
): Promise<void> {
    const reader = plan.helperName(row.id, "from");
    const said = await from.runIn(reader, ["sh", "-c", 'pg_controldata "$PGDATA"']);
    const end = said.code === 0 ? lastCheckpoint(said.output) : null;
    await from.composeDown(reader).catch(() => undefined);
    if (!end) throw notWhole("it did not stop cleanly");

    const ask = (query: string) => askNew(following, row, to, query);
    const deadline = followClock.now() + LAST_CHANGES_MS;
    // Past where the last checkpoint begins is past all of it: a record counts once it
    // has been read whole.
    while ((await ask(`SELECT pg_last_wal_replay_lsn() > '${end}'::pg_lsn`)) !== "t") {
        if (followClock.now() > deadline) throw notWhole("the last changes did not arrive");
        await followClock.wait(200);
    }
    if ((await ask("SELECT pg_promote(true, 60)")) !== "t")
        throw notWhole("it did not open on its own");
    // Neither the old one's address and password nor its permission stay behind.
    await ask("ALTER SYSTEM RESET primary_conninfo");
    await forbidFollowing(to, followerName(row.id), ask);
    await to.runIn(followerName(row.id), ["sh", "-c", 'rm -f "$PGDATA/polaris-following"']);
    await moves.stopAndSee(to, followerName(row.id), graceSeconds);
    await to.composeDown(following.project);
}

const notWhole = (detail: string) => new moves.MoveFailed({ code: "copy", detail });

const words = (error: unknown) =>
    (error instanceof Error ? error.message : String(error)).slice(0, 300);
