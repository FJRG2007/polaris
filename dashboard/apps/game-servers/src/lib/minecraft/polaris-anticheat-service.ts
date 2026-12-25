/**
 * Polaris's anti-cheat engine on one server: switching it, and what it reports.
 *
 * The decisions about the environment are `polaris-anticheat`'s; this reads and
 * writes it, checks that a report comes from the server it names, and keeps what
 * the plugin caught for the evidence window the Anti-cheat tab scores over.
 */

import { GAME_ALERTS, tellGameOwner } from "../games-alerts";
import { gameCatalogs } from "../../../messages";
import { ownerLocale } from "../owner-words";
import { gameMessage } from "../game-message";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import {
    MODS_KEY,
    TOKEN_KEY,
    carriesFile,
    componentFileFor,
    keyedMods,
    loginOn,
    modUrl,
    withMod
} from "./polaris-login";
import { PROJECTS_KEY, SOFTWARE_KEY, unfitGuardRemoved } from "./join-guard";
import { PUBLIC_MOD_FILES, anticheatBundled } from "./polaris-mod-files";
import { modToken } from "./mod-token";
import { mapUrlRewrites } from "./maps";
import { mapAddresses } from "./world-address";
import { EVIDENCE_WINDOW_MS, readXray } from "./xray";
import { engineScore, reasonLine } from "./suspicion";
import * as anticheat from "./polaris-anticheat";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

const { publicAppUrl } = host.domainService;
const { listEnvVars, setEnvVars } = host.envVarService;
const { readInstallEnvSecret } = host.appsInstallSecret;
const { rateLimit } = host.rateLimitService;

export interface AnticheatState {
    readonly on: boolean;
    /** Whether the engine runs on this server's software at all. */
    readonly supported: boolean;
    /** What carries it here: the plugin, or the Polaris mod, with the engine nested
     *  in it and its own anti-xray. */
    readonly kind: "plugin" | "engine" | "mod" | null;
    /** Whether this Polaris has an address the server can download it from. */
    readonly reachable: boolean;
}

export async function anticheatState(
    applicationId: string,
    ownerId: string
): Promise<AnticheatState> {
    const [vars, publicUrl] = await Promise.all([
        listEnvVars("application", applicationId, ownerId),
        publicAppUrl().catch(() => null)
    ]);
    const env = new Map(vars.map((entry) => [entry.key, entry.value ?? ""]));
    const build = anticheat.anticheatBuildFor(
        env.get(SOFTWARE_KEY) ?? "",
        env.get("VERSION") ?? ""
    );
    return {
        on: anticheat.anticheatActive(env),
        supported: build !== null,
        kind: build?.kind ?? null,
        reachable: publicUrl !== null
    };
}

/** Switch the engine. The caller restarts the server onto it. */
export async function setAnticheat(
    installedAppId: string,
    applicationId: string,
    ownerId: string,
    on: boolean
): Promise<void> {
    const vars = await listEnvVars("application", applicationId, ownerId);
    const current = new Map(vars.map((entry) => [entry.key, entry.value ?? ""]));
    let writes: Map<string, string>;
    if (on) {
        const build = anticheat.anticheatBuildFor(
            current.get(SOFTWARE_KEY) ?? "",
            current.get("VERSION") ?? ""
        );
        if (!build) {
            throw new Error(gameMessage("games", "lib.anticheatUnsupported"));
        }
        // The server downloads the plugin from this address when it boots and
        // reports to it, and a LAN-only name does not resolve inside a container.
        const baseUrl = await publicAppUrl();
        if (baseUrl === null) {
            throw new Error(gameMessage("games", "lib.anticheatNeedsAddress"));
        }
        if (!(await anticheatBundled(build.file))) {
            throw new Error(
                build.kind !== "mod"
                    ? gameMessage("games", "lib.noAnticheatPlugin")
                    : gameMessage("games", "lib.noModBuild")
            );
        }
        // The token the server already has, when the login plugin gave it one:
        // one secret per server, so neither switch strands the other.
        const token =
            (await readInstallEnvSecret(applicationId, ownerId, TOKEN_KEY)) ??
            randomBytes(32).toString("hex");
        writes = anticheat.anticheatEnableEnv(current, {
            baseUrl,
            modKey: modToken(),
            installedAppId,
            token
        });
    } else {
        writes = anticheat.anticheatDisableEnv(current);
    }
    await setEnvVars("application", applicationId, ownerId, anticheat.anticheatEnvWrites(writes));
}

/**
 * The game's flight check handed to the engine on every server where it already
 * runs (`flightHandover`) - the servers protected before Polaris did this when
 * switching it on. Written for the next start, never forced into a running one;
 * an owner's own value is left alone, and once written this does nothing more
 * there.
 */
export async function adoptFlightHandover(): Promise<{ handed: number }> {
    const installs = await prisma.installedApp.findMany({
        where: { catalogId: "minecraft", status: { not: "removed" }, applicationId: { not: null } },
        select: { id: true, ownerId: true, applicationId: true }
    });
    // The keys the decision rests on, for every server in one read.
    const rows = await prisma.envVar.findMany({
        where: {
            scopeType: "application",
            scopeId: { in: installs.map((install) => install.applicationId!) },
            key: {
                in: [
                    anticheat.ANTICHEAT_KEY,
                    anticheat.ANTIXRAY_KEY,
                    anticheat.FLIGHT_KEY,
                    anticheat.FLIGHT_BY_KEY,
                    "MODS",
                    SOFTWARE_KEY,
                    "VERSION"
                ]
            }
        },
        select: { scopeId: true, key: true, value: true }
    });
    const envs = new Map<string, Map<string, string>>();
    for (const row of rows) {
        const env = envs.get(row.scopeId) ?? new Map<string, string>();
        env.set(row.key, row.value ?? "");
        envs.set(row.scopeId, env);
    }
    let handed = 0;
    for (const install of installs) {
        const writes = anticheat.flightHandover(envs.get(install.applicationId!) ?? new Map());
        if (!writes) continue;
        try {
            await setEnvVars(
                "application",
                install.applicationId!,
                install.ownerId,
                anticheat.anticheatEnvWrites(writes)
            );
            handed += 1;
        } catch (caught) {
            console.error(`[minecraft-anticheat] could not hand flight over for ${install.id}:`, caught);
        }
    }
    return { handed };
}

/**
 * Switch the engine on wherever it runs and nobody has decided either way - the
 * servers made before it came on by default. The change is written, not applied:
 * a server loads the plugin on its next start, and nobody is disconnected for it
 * now. Once written it is a decision like any other, so this never touches that
 * server again, and an owner's `off` is never undone.
 *
 * Only where this Polaris has a public address, which the server downloads the
 * plugin from; without one there is nothing to write yet, and the next sweep
 * after an address is set does it.
 */
export async function adoptAnticheatDefaults(): Promise<{ adopted: number }> {
    const baseUrl = await publicAppUrl().catch(() => null);
    if (baseUrl === null) return { adopted: 0 };
    const installs = await prisma.installedApp.findMany({
        where: { catalogId: "minecraft", status: { not: "removed" }, applicationId: { not: null } },
        select: { id: true, ownerId: true, applicationId: true }
    });
    // The two keys the decision rests on, for every server in one read, so only
    // the servers still waiting for it are read in full.
    const rows = await prisma.envVar.findMany({
        where: {
            scopeType: "application",
            scopeId: { in: installs.map((install) => install.applicationId!) },
            key: { in: [anticheat.ANTICHEAT_KEY, SOFTWARE_KEY, "VERSION"] }
        },
        select: { scopeId: true, key: true, value: true }
    });
    const deciding = new Map<string, Map<string, string>>();
    for (const row of rows) {
        const env = deciding.get(row.scopeId) ?? new Map<string, string>();
        env.set(row.key, row.value ?? "");
        deciding.set(row.scopeId, env);
    }
    const waiting = installs.filter((install) =>
        anticheat.wantsDefaultAnticheat(deciding.get(install.applicationId!) ?? new Map())
    );
    let adopted = 0;
    for (const install of waiting) {
        const applicationId = install.applicationId!;
        try {
            const vars = await listEnvVars("application", applicationId, install.ownerId);
            const current = new Map(vars.map((entry) => [entry.key, entry.value ?? ""]));
            if (!anticheat.wantsDefaultAnticheat(current)) continue;
            const build = anticheat.anticheatBuildFor(
                current.get(SOFTWARE_KEY) ?? "",
                current.get("VERSION") ?? ""
            );
            if (build === null || !(await anticheatBundled(build.file))) continue;
            const token =
                (await readInstallEnvSecret(applicationId, install.ownerId, TOKEN_KEY)) ??
                randomBytes(32).toString("hex");
            const writes = anticheat.anticheatEnableEnv(current, {
                baseUrl,
                modKey: modToken(),
                installedAppId: install.id,
                token
            });
            await setEnvVars(
                "application",
                applicationId,
                install.ownerId,
                anticheat.anticheatEnvWrites(writes)
            );
            adopted += 1;
        } catch (caught) {
            // One server that cannot be read is not a reason to skip the rest.
            console.error(
                `[minecraft-anticheat] could not switch it on for ${install.id}:`,
                caught
            );
        }
    }
    return { adopted };
}

/**
 * Put the Polaris mod on every server whose software and release Polaris has a
 * mod build for, whatever its switches say (`componentFileFor`): the servers
 * made before it was always there, a server whose owner switched the login and
 * the anti-cheat off, and a server that just moved to a release with a build.
 * Written for the next start, never forced into a running one. Only `MODS`
 * changes for the mod: an anti-xray switched off stays off, and the login stays
 * as it was.
 *
 * The same pass moves every jar this dashboard serves to its keyed address
 * (`keyedMods`), on every server and whatever its software: a server written
 * before the address carried a key would otherwise boot from the old one, which
 * only lets a handful of downloads through. And it moves a map's `WORLD` and
 * `RESOURCE_PACK` to where this dashboard serves them (`mapUrlRewrites`), when
 * Polaris wrote them and they name anywhere else. And it takes the join password
 * plugin off a server on a release that plugin stops at boot
 * (`unfitGuardRemoved`) - the one password project Polaris removes on its own.
 */
export async function adoptPolarisComponent(): Promise<{ adopted: number }> {
    const baseUrl = await publicAppUrl().catch(() => null);
    // Also where a map's world and pack are served from now. A server created
    // when they came from somewhere else, or before the key or the address
    // changed, is moved to here by the same pass - on its next start it fetches
    // a world only if it never got one, and a pack on every join.
    const addresses = await mapAddresses();
    const installs = await prisma.installedApp.findMany({
        where: { catalogId: "minecraft", status: { not: "removed" }, applicationId: { not: null } },
        select: { id: true, ownerId: true, applicationId: true }
    });
    const rows = await prisma.envVar.findMany({
        where: {
            scopeType: "application",
            scopeId: { in: installs.map((install) => install.applicationId!) },
            key: {
                in: [MODS_KEY, PROJECTS_KEY, SOFTWARE_KEY, "VERSION", "WORLD", "RESOURCE_PACK"]
            }
        },
        select: { scopeId: true, key: true, value: true }
    });
    const envs = new Map<string, Map<string, string>>();
    for (const row of rows) {
        const env = envs.get(row.scopeId) ?? new Map<string, string>();
        env.set(row.key, row.value ?? "");
        envs.set(row.scopeId, env);
    }
    const bundled = new Map<string, boolean>();
    let adopted = 0;
    for (const install of installs) {
        const env = envs.get(install.applicationId!) ?? new Map<string, string>();
        const file = componentFileFor(env.get(SOFTWARE_KEY) ?? "", env.get("VERSION") ?? "");
        const mods = env.get(MODS_KEY) ?? "";
        const keyed = keyedMods(mods, PUBLIC_MOD_FILES, modToken());
        // The engine plugin off a release whose Java cannot load it.
        const unfit = anticheat.unfitAnticheatRemoved(
            keyed,
            env.get(SOFTWARE_KEY) ?? "",
            env.get("VERSION") ?? ""
        );
        let wanted = unfit ?? keyed;
        if (baseUrl !== null && file !== null && !carriesFile(wanted, file)) {
            if (!bundled.has(file))
                bundled.set(file, await anticheatBundled(file).catch(() => false));
            if (bundled.get(file)) wanted = withMod(wanted, modUrl(baseUrl, file, modToken()));
        }
        const rewrites = Object.entries(mapUrlRewrites(env, addresses)).map(([key, value]) => ({
            key,
            value,
            isSecret: false
        }));
        const projects = unfitGuardRemoved(
            env.get(PROJECTS_KEY) ?? "",
            env.get(SOFTWARE_KEY) ?? "",
            env.get("VERSION") ?? ""
        );
        if (projects !== null)
            rewrites.push({ key: PROJECTS_KEY, value: projects, isSecret: false });
        if (unfit !== null) rewrites.push({ key: anticheat.ANTICHEAT_KEY, value: "", isSecret: false });
        if (wanted === mods && rewrites.length === 0) continue;
        try {
            await setEnvVars("application", install.applicationId!, install.ownerId, [
                ...(wanted === mods ? [] : [{ key: MODS_KEY, value: wanted, isSecret: false }]),
                ...rewrites
            ]);
            adopted += 1;
        } catch (caught) {
            console.error(
                `[minecraft-component] could not add the Polaris mod to ${install.id}:`,
                caught
            );
        }
    }
    return { adopted };
}

/**
 * The server a report is from, when it carries that server's token and still has
 * the engine switched on - or Polaris login, whose NeoForge mod reports what its
 * anti-xray catches whatever the engine's switch says. An unknown server and a wrong
 * token are the same answer.
 */
export async function authorizeReporter(
    request: Request,
    installedAppId: string
): Promise<{ installedAppId: string; ownerId: string; modded: boolean } | null> {
    const header = request.headers.get("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!presented) return null;
    const install = await prisma.installedApp.findFirst({
        where: { id: installedAppId, status: { not: "removed" }, applicationId: { not: null } },
        select: { applicationId: true, ownerId: true }
    });
    if (!install?.applicationId) return null;
    const vars = await listEnvVars("application", install.applicationId, install.ownerId);
    const env = new Map(vars.map((entry) => [entry.key, entry.value ?? ""]));
    if (!anticheat.anticheatOn(env) && !loginOn(env)) return null;
    const token = await readInstallEnvSecret(install.applicationId, install.ownerId, TOKEN_KEY);
    const digest = (value: string) => createHash("sha256").update(value).digest();
    if (!token || !timingSafeEqual(digest(presented), digest(token))) return null;
    return { installedAppId, ownerId: install.ownerId, modded: anticheat.moddedServer(env) };
}

/**
 * Where the server's X-Ray honeypots are, as the plugin reads them: [dimension,
 * x, y, z] with 0 for the Overworld and 1 for the Nether. Its anti-xray hides
 * every buried ore but these, so the traps are what an X-Ray client still shows.
 */
export async function honeypotsFor(installedAppId: string): Promise<number[][]> {
    const row = await prisma.installedApp.findUnique({
        where: { id: installedAppId },
        select: { config: true }
    });
    if (!row) return [];
    return readXray(host.appsInstallConfig.readInstallConfig(row.config)).honeypots.map((trap) => [
        trap.dimension === "minecraft:the_nether" ? 1 : 0,
        trap.x,
        trap.y,
        trap.z
    ]);
}

/** One flag as the plugin sends it, already validated by the route. */
export interface ReportedFlag {
    readonly player: string;
    readonly check: string;
    readonly vl: number;
    readonly verbose: string;
    readonly at: number;
}

/** Reports one server may send in a minute. The plugin sends one every five
 *  seconds at most (twelve a minute), each capped by the route; the room above
 *  that is for retries after Polaris was unreachable. */
export const REPORTS_PER_MINUTE = 60;

/**
 * Keep what a server reported. Times from the server's clock are trusted only
 * within a minute of Polaris's, so a server with a wrong clock cannot file
 * evidence in the past or the future.
 */
export async function recordFlags(
    server: {
        readonly installedAppId: string;
        readonly ownerId: string;
        /** Whether it runs mods, which changes what its alerts are worth. */
        readonly modded?: boolean;
    },
    flags: readonly ReportedFlag[]
): Promise<{ kept: number; limited: boolean }> {
    const { installedAppId } = server;
    const allowed = await rateLimit(
        `minecraft-anticheat:${installedAppId}`,
        REPORTS_PER_MINUTE,
        60_000
    ).catch(() => ({ ok: true }));
    if (!allowed.ok) return { kept: 0, limited: true };
    const now = Date.now();
    const rows = flags.map((flag) => ({
        installedAppId,
        player: flag.player.toLowerCase(),
        playerName: flag.player,
        check: flag.check,
        violations: Math.round(flag.vl),
        verbose: flag.verbose,
        at: new Date(Math.abs(flag.at - now) <= 60_000 ? flag.at : now)
    }));
    const players = [...new Set(rows.map((row) => row.player))];
    const before = await alertsPerPlayer(installedAppId, players, now);
    if (rows.length > 0) await prisma.minecraftAnticheatFlag.createMany({ data: rows });
    await tellOwner(server, players, before, now).catch(() => undefined);
    // Evidence older than the window counts for nothing, and is let go as new
    // evidence arrives rather than on a timer of its own.
    await prisma.minecraftAnticheatFlag
        .deleteMany({ where: { installedAppId, at: { lt: new Date(now - EVIDENCE_WINDOW_MS) } } })
        .catch(() => undefined);
    return { kept: rows.length, limited: false };
}

/** What the engine caught per player within the evidence window, newest first:
 *  every check with how often it failed, and the latest flags to show. */
export interface EngineRecord {
    readonly name: string;
    readonly checks: readonly {
        readonly check: string;
        readonly alerts: number;
        readonly maxViolations: number;
        readonly lastAt: number;
    }[];
    readonly recent: readonly {
        readonly check: string;
        readonly violations: number;
        readonly verbose: string;
        readonly at: number;
    }[];
}

/** Flags listed per player on the tab. */
const RECENT_PER_PLAYER = 20;
/** How many players' lists are read at the same time. */
const PLAYERS_AT_ONCE = 6;

export async function engineRecords(installedAppId: string): Promise<EngineRecord[]> {
    const since = new Date(Date.now() - EVIDENCE_WINDOW_MS);
    const groups = await prisma.minecraftAnticheatFlag.groupBy({
        by: ["player", "check"],
        where: { installedAppId, at: { gte: since } },
        _count: { _all: true },
        _max: { violations: true, at: true, playerName: true }
    });
    // The newest few per player and no more. The counts above are what the tab
    // totals; these rows are only the list under each player, so one query per
    // player bounded to what is shown, rather than two thousand plugin lines read
    // for the whole server and most of them thrown away. Through the query API
    // rather than a window function, because a raw query here would have to
    // compare a uuid column to a text parameter, which Postgres refuses without
    // a cast that SQLite does not have.
    //
    // A few at a time: a server with a hundred flagged players would otherwise
    // ask for a hundred queries at once, which is the whole connection pool and
    // every other request on the instance waiting behind this tab.
    const players = [...new Set(groups.map((group) => group.player))];
    const rows: {
        player: string;
        check: string;
        violations: number;
        verbose: string;
        at: Date;
    }[] = [];
    for (let start = 0; start < players.length; start += PLAYERS_AT_ONCE) {
        const batch = await Promise.all(
            players.slice(start, start + PLAYERS_AT_ONCE).map((player) =>
                prisma.minecraftAnticheatFlag.findMany({
                    where: { installedAppId, player, at: { gte: since } },
                    orderBy: { at: "desc" },
                    take: RECENT_PER_PLAYER,
                    select: { player: true, check: true, violations: true, verbose: true, at: true }
                })
            )
        );
        rows.push(...batch.flat());
    }
    const records = new Map<
        string,
        {
            name: string;
            checks: EngineRecord["checks"][number][];
            recent: EngineRecord["recent"][number][];
        }
    >();
    for (const group of groups) {
        const held = records.get(group.player) ?? {
            name: group._max.playerName ?? group.player,
            checks: [],
            recent: []
        };
        held.checks.push({
            check: group.check,
            alerts: group._count._all,
            maxViolations: group._max.violations ?? 0,
            lastAt: group._max.at?.getTime() ?? 0
        });
        records.set(group.player, held);
    }
    for (const row of rows) {
        const held = records.get(row.player);
        if (!held || held.recent.length >= RECENT_PER_PLAYER) continue;
        held.recent.push({
            check: row.check,
            violations: row.violations,
            verbose: row.verbose,
            at: row.at.getTime()
        });
    }
    return [...records.values()].map((held) => ({
        name: held.name,
        checks: held.checks.sort((left, right) => right.alerts - left.alerts),
        recent: held.recent
    }));
}

/** Forget one player's flags, when a moderator clears them. */
export async function clearEngineFlags(installedAppId: string, player: string): Promise<void> {
    await prisma.minecraftAnticheatFlag.deleteMany({
        where: { installedAppId, player: player.toLowerCase() }
    });
}

/** Everything kept about a server that no longer exists. */
export async function clearAnticheatFlags(installedAppId: string): Promise<void> {
    await prisma.minecraftAnticheatFlag
        .deleteMany({ where: { installedAppId } })
        .catch(() => undefined);
}

/** Each player's checks and alert counts within the window. */
async function alertsPerPlayer(
    installedAppId: string,
    players: readonly string[],
    now: number
): Promise<Map<string, { name: string; checks: { check: string; alerts: number }[] }>> {
    const groups = await prisma.minecraftAnticheatFlag.groupBy({
        by: ["player", "check"],
        where: {
            installedAppId,
            player: { in: [...players] },
            at: { gte: new Date(now - EVIDENCE_WINDOW_MS) }
        },
        _count: { _all: true },
        _max: { playerName: true }
    });
    const found = new Map<string, { name: string; checks: { check: string; alerts: number }[] }>();
    for (const group of groups) {
        const held = found.get(group.player) ?? {
            name: group._max.playerName ?? group.player,
            checks: []
        };
        held.checks.push({ check: group.check, alerts: group._count._all });
        found.set(group.player, held);
    }
    return found;
}

/**
 * Tell the owner the first time a player's alerts make them look likely to be
 * cheating within the window - once, when the score crosses that line, not on
 * every alert after it. Nothing is done to the player: that is the owner's call,
 * or the plugin's own punishments.
 */
async function tellOwner(
    server: {
        readonly installedAppId: string;
        readonly ownerId: string;
        readonly modded?: boolean;
    },
    players: readonly string[],
    before: Map<string, { name: string; checks: { check: string; alerts: number }[] }>,
    now: number
): Promise<void> {
    const after = await alertsPerPlayer(server.installedAppId, players, now);
    const serious = (checks: readonly { check: string; alerts: number }[] | undefined) => {
        const level = engineScore(checks ?? [], server.modded ?? false).level;
        return level === "likely" || level === "confirmed";
    };
    const crossed = players.filter(
        (key) => !serious(before.get(key)?.checks) && serious(after.get(key)?.checks)
    );
    if (crossed.length === 0) return;
    const install = await prisma.installedApp.findUnique({
        where: { id: server.installedAppId },
        select: { name: true }
    });
    for (const key of crossed) {
        const record = after.get(key)!;
        const score = engineScore(record.checks, server.modded ?? false);
        const locale = await ownerLocale(server.ownerId);
        const t = gameCatalogs.translator(locale, "games");
        const said = gameCatalogs.translator(locale, "minecraft");
        await tellGameOwner({
            userId: server.ownerId,
            event: GAME_ALERTS.anticheat,
            title: t("notify.likelyCheatingTitle", {
                name: record.name,
                server: install?.name ?? "Minecraft"
            }),
            body: t("notify.likelyCheatingBody", {
                reasons: score.why.map((reason) => reasonLine(reason, said)).join(". ")
            }),
            href: `/game-servers/${server.installedAppId}/security`,
            level: "warning",
            actionRequired: true
        });
    }
}
