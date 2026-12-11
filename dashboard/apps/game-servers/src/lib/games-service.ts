/**
 * Every game server this owner runs, whatever edition, as one list.
 *
 * A game server is an installed marketplace app whose manifest declares the
 * game-server capability, so this is a view over the same installs the app pages
 * manage rather than a second place servers can exist. Each row carries what the
 * list actually shows - who is playing and where to connect - which is a live
 * read per server, gathered in parallel and never allowed to fail the list: a
 * server that is still booting is a row that says so, not a page that errors.
 */

import { gameMessage } from "./game-message";
import { type GameId, gameOfServer, softwareLabel } from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { freemem, totalmem } from "node:os";
import { RELEASE_KEY } from "./games-create";
import { concreteRelease } from "./minecraft/server-release";
import type { CrashLoop } from "./crash-loop";
import { readServerUptime } from "./games-uptime";
import { gameServerCatalogIds } from "./game-catalog";
import { shelfWhere } from "./shelf";
import { hasCrossplay } from "./minecraft/blueprints";
import { drainQueue } from "./minecraft/queue-service";
import { adoptRoutedAddress, gameServerAddress } from "./minecraft/address";
import { sweepArkTimeouts } from "./ark/timeout-service";
import { primaryIdentifier } from "./fivem/players";
import {
    applyFivemAccess,
    applyFivemFirewallBans,
    applyPendingSetup,
    getFivemPlayers,
    sweepFivemBans
} from "./fivem/service";
import { sweepTimeouts } from "./minecraft/timeout-service";
import { applyPendingRules } from "./minecraft/rules-service";
import { applyAllowList, getArkPlayers } from "./ark/service";
import { applyPendingArkRules } from "./ark/settings-service";
import { enforcePlayerAddresses } from "./minecraft/player-access";
import { PROJECTS_KEY, SOFTWARE_KEY } from "./minecraft/join-guard";
import { sweepInventorySnapshots } from "./minecraft/inventory-service";
import {
    applyFirewallBans,
    editionOf,
    getServerPlayers,
    resolveInstalls,
    type MinecraftInstall
} from "./minecraft/service";
import {
    probeListening,
    probeReach,
    portsFromSourceConfig,
    reachConfirmedAt
} from "./minecraft/reach";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";

const { listHosts } = host.hostService;
const { readServerOptions } = host.serverOptions;
const { getHostLanIp } = host.hostAddress;
const { hostPortForApp } = host.deployService;
const { getLocalEnvironment } = host.networkService;
const { findApp, isGameServerApp } = host.appsCatalog;
const { getPortBlocks, getPortPolicy } = host.appsPortBlockStore;
const { readInstallConfig } = host.appsInstallConfig;
const { getServerMetrics, peekServerMetrics } = host.serverMetricsService;
const { gameReachAdvice, gameStoppedAdvice } = host.appsPortAdvice;
type InstallConfig = AppHostTypes["InstallConfig"];
type GamePortRow = AppHostTypes["GamePortRow"];
type GamePortsReading = AppHostTypes["GamePortsReading"];
type GamePortsPage = AppHostTypes["GamePortsPage"];
type GamePortsQuery = AppHostTypes["GamePortsQuery"];

/** How many players the server was built for. */
const SLOTS_VAR = "MAX_PLAYERS";

/** The release it was asked for, which is the release it runs only when it names
 *  one - the install's own record is the better answer (see `releaseOf`). */
const RELEASE_VAR = "VERSION";

/** What it runs the release on: Paper, Fabric, Vanilla. */
const SOFTWARE_VAR = SOFTWARE_KEY;

/** The plugin list, which is where a Java server's crossplay lives: Bedrock
 *  clients get in because Geyser is installed, not because a setting says so. */
const CROSSPLAY_VAR = PROJECTS_KEY;

/** Whether a catalog id names a game server rather than any other installed app.
 *  The manifest's capability is the authority - a game server is not a list of
 *  known ids, it is anything that declares itself one. */
export { isGameServerApp };

/** A machine a server can be created on, with what it has left to give. */
export interface GameMachine {
    readonly id: string;
    readonly name: string;
    /** What the machine has, when Polaris can measure it. */
    readonly memoryTotalBytes: number | null;
    readonly memoryFreeBytes: number | null;
    /** Memory this owner's game servers on it are already promised. */
    readonly committedMb: number;
}

/**
 * What the list can say about a server from Polaris' own records: where it runs,
 * where a player connects, and whether it is meant to be up.
 *
 * Nothing here asks a container anything, so the whole list is a handful of
 * queries rather than a probe per server - which is why the page can paint the
 * machine and the address at once and let the live read catch up.
 */
export interface GameServerFacts {
    readonly id: string;
    readonly name: string;
    readonly catalogId: string;
    readonly catalogName: string;
    /** Which game it plays, for the screens that offer different things per game.
     *  Null for an install whose manifest calls itself a game server and which no
     *  game claims, which is a catalog that has drifted rather than a state a row
     *  should render as something. */
    readonly game: GameId | null;
    /** The service backing it, for the screens that reach past the game - its
     *  files, its logs. Null for an install whose deploy never completed. */
    readonly applicationId: string | null;
    /** The machine it runs on. */
    readonly serverName: string | null;
    /** Whether it is meant to be up. Whether it is actually answering is the
     *  live read, which costs a round trip to the server itself. */
    readonly running: boolean;
    readonly address: string | null;
    /** How many players it was built for. Read from the setting rather than from
     *  the running server, so the list can say "0 / 20" about one that is down -
     *  a dash there reads as "unknown", and the number is not unknown. */
    readonly slots: number | null;
    /**
     * The release it runs, for the games where which one matters.
     *
     * Minecraft only in practice, and there it is what decides whether somebody can
     * join at all: a client is one release and so is the server. The resolved
     * release rather than the setting, which is very often the literal LATEST and
     * says nothing about what is on disk. Null for a game that updates itself, and
     * for a server built before Polaris wrote this down.
     */
    readonly release: string | null;
    /** What the server runs the release on - Paper, Fabric, Vanilla - which is the
     *  other half of what decides whether a mod or a plugin fits it. Null for a
     *  game or an edition with only one. */
    readonly software: string | null;
    /** java | bedrock, for the one game with two. Null for the games with one. */
    readonly edition: string | null;
    /** Whether Bedrock clients can join this Java server too. */
    readonly crossplay: boolean;
    /** The last minute it was seen answering, so a stopped server can say when it
     *  was last up rather than only that it is not. */
    readonly lastOnlineAt: string | null;
    /** When the run it is still in began, for one that is up. */
    readonly onlineSince: string | null;
    /** Why there is no address, when there is none. */
    readonly message: string | null;
}

/**
 * One person on a server right now.
 *
 * The id is what a rule can be written against and it is not the name: ARK has
 * no username to moderate - a character can be renamed at will - so its rows are
 * keyed by the Steam id, while a Minecraft name is the identity and there is
 * nothing else to carry. A screen that only lists people uses the name; one that
 * offers a verb needs the id.
 */
export interface PresencePlayer {
    readonly name: string;
    readonly id: string | null;
    /** When the visit they are on began, ISO 8601, as the live feed recorded it.
     *  Absent from a reading nobody recorded, which is every one but the feed's. */
    readonly since?: string | null;
}

/** Who is on one server, in the one shape every screen that shows it reads. */
export interface ServerPresence {
    readonly id: string;
    readonly answering: boolean;
    /** Whether the container is actually up, when that can be seen from here.
     *  A server Polaris means to be running and that is not is neither stopped
     *  nor starting, and the row has to be able to say so. */
    readonly containerRunning: boolean | null;
    readonly online: number;
    readonly max: number;
    readonly players: readonly PresencePlayer[];
    /** Why it is not answering, when it is not. */
    readonly message: string | null;
    /**
     * Set when it is failing to start rather than taking its time, or was stopped
     * for doing so.
     *
     * Carried by the frame rather than left to the poll, because the frame is laid
     * over the poll's reading every few seconds - a field this did not carry would
     * appear once and then be wiped by the next heartbeat, which is a worse bug
     * than not showing it at all.
     */
    readonly crashLoop: CrashLoop | null;
}

/** The same reading with the names alone, for the list that only prints them. */
export interface GameServerLive extends Omit<ServerPresence, "players"> {
    readonly players: readonly string[];
}

/**
 * One server's facts, for a panel rather than a list.
 *
 * Built from the same read as the list on purpose: where a server lives and what a
 * player types are worked out in exactly one place, and a server's own page saying
 * something different from its row would be the kind of disagreement nobody can
 * resolve without reading both.
 */
export async function gameServerFacts(
    ownerId: string,
    installedAppId: string
): Promise<GameServerFacts | null> {
    // Asked for this one alone: the rest of the list would be read to be thrown away.
    const servers = await listGameServerFacts(ownerId, [installedAppId], [installedAppId]);
    return servers.find((server) => server.id === installedAppId) ?? null;
}

/** The ids of a set of rows that have one, for an `in` filter. */
function presentIds(values: readonly (string | null)[]): string[] {
    return values.filter((value): value is string => value !== null);
}

/** The game servers this person runs, plus any they were given access to, and
 *  everything Polaris already knows about them, newest first. */
type ShelfFilter = Parameters<typeof shelfWhere>[1];

/** The servers one person may reach: on a given shelf when one is named, or every
 *  one they own or were given when not. Removed servers never. */
function reachableWhere(
    ownerId: string,
    alsoIds: readonly string[],
    shelf?: ShelfFilter
): Prisma.InstalledAppWhereInput {
    const live = { status: { not: "removed" } };
    if (shelf) return { AND: [shelfWhere(ownerId, shelf, alsoIds), live] };
    const mine = { ownerId, ...live };
    return alsoIds.length > 0 ? { OR: [mine, { id: { in: [...alsoIds] }, ...live }] } : mine;
}

/** Where the next page of game servers starts: the last name and id handed out. */
function encodeNameCursor(name: string, id: string): string {
    return Buffer.from(JSON.stringify([name, id])).toString("base64url");
}

function decodeNameCursor(raw: string | null): { name: string; id: string } | null {
    if (!raw) return null;
    try {
        const [name, id] = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown[];
        return typeof name === "string" && typeof id === "string" ? { name, id } : null;
    } catch {
        return null;
    }
}

/**
 * The game servers somebody may pick, a page at a time: their own and the ones
 * they were given, searched by name in the database and ordered by name, so a
 * picker never holds more than the pages scrolled through.
 */
export async function gameServerOptionsPage(
    ownerId: string,
    alsoIds: readonly string[],
    request: {
        query: string;
        cursor: string | null;
        limit: number;
        ids?: readonly string[];
        /** The workspace the picker is open on; every server reachable when absent. */
        shelf?: ShelfFilter;
    }
): Promise<{ items: { id: string; name: string }[]; next: string | null }> {
    const after = decodeNameCursor(request.cursor);
    const rows = await prisma.installedApp.findMany({
        where: {
            AND: [
                reachableWhere(ownerId, alsoIds, request.shelf),
                { catalogId: { in: gameServerCatalogIds() } },
                ...(request.ids ? [{ id: { in: [...request.ids] } }] : []),
                ...(request.query
                    ? [{ name: { contains: request.query, mode: "insensitive" as const } }]
                    : []),
                ...(after
                    ? [
                          {
                              OR: [
                                  { name: { gt: after.name } },
                                  { name: after.name, id: { gt: after.id } }
                              ]
                          }
                      ]
                    : [])
            ]
        },
        select: { id: true, name: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        // One past the page: the extra row is how the end is known without counting.
        take: request.limit + 1
    });
    const page = rows.slice(0, request.limit);
    const last = page[page.length - 1];
    return {
        items: page,
        next: rows.length > request.limit && last ? encodeNameCursor(last.name, last.id) : null
    };
}

export async function listGameServerFacts(
    ownerId: string,
    alsoIds: readonly string[] = [],
    /** Only these servers, when the caller wants no others. */
    only?: readonly string[],
    /** The workspace the list is open on; every server reachable when absent, which
     *  is what background work and the MCP tools want. */
    shelf?: ShelfFilter
): Promise<GameServerFacts[]> {
    const installs = await prisma.installedApp.findMany({
        where: {
            ...reachableWhere(ownerId, alsoIds, shelf),
            catalogId: { in: gameServerCatalogIds() },
            ...(only ? { id: { in: [...only] } } : {})
        },
        select: {
            id: true,
            ownerId: true,
            name: true,
            catalogId: true,
            applicationId: true,
            targetId: true,
            config: true
        },
        orderBy: { createdAt: "desc" }
    });
    if (installs.length === 0) return [];
    // A server on an organization's shelf, or one shared with this person, runs
    // on its creator's project and machine, not the reader's.
    const owners = [...new Set(installs.map((install) => install.ownerId))];

    const [targets, apps] = await Promise.all([
        prisma.deployTarget.findMany({
            where: { id: { in: presentIds(installs.map((install) => install.targetId)) } },
            select: { id: true, name: true }
        }),
        prisma.application.findMany({
            where: {
                id: { in: presentIds(installs.map((install) => install.applicationId)) },
                environment: { project: { ownerId: { in: owners } } }
            },
            select: {
                id: true,
                sourceConfig: true,
                desiredState: true,
                currentDeploymentId: true,
                target: { select: { kind: true, hostId: true } }
            }
        })
    ]);
    const targetName = new Map(targets.map((target) => [target.id, target.name]));
    const appOf = new Map(apps.map((app) => [app.id, app]));
    const local = apps.some((app) => app.target.kind === "local" || !app.target.hostId);

    // An address needs the release the server actually publishes on, and the
    // machine's own address for every server without a name of its own. Both are
    // read once for the whole list rather than per row.
    const [isolated, hosts, lanIp, settings] = await Promise.all([
        prisma.deployment
            .findMany({
                where: {
                    id: { in: presentIds(apps.map((app) => app.currentDeploymentId)) },
                    isolated: true
                },
                select: { id: true }
            })
            .then((rows) => new Set(rows.map((row) => row.id))),
        prisma.host
            .findMany({
                where: { id: { in: presentIds(apps.map((app) => app.target.hostId)) }, ownerId: { in: owners } },
                select: { id: true, address: true }
            })
            .then((rows) => new Map(rows.map((row) => [row.id, row.address]))),
        local ? getHostLanIp().catch(() => null) : null,
        prisma.envVar
            .findMany({
                where: {
                    scopeType: "application",
                    scopeId: { in: apps.map((app) => app.id) },
                    // The three settings the list itself renders. One query for all
                    // of them: a second one per field would be a query per column.
                    key: { in: [SLOTS_VAR, RELEASE_VAR, SOFTWARE_VAR, CROSSPLAY_VAR] }
                },
                select: { scopeId: true, key: true, value: true }
            })
            .then((rows) => {
                const byApp = new Map<string, Map<string, string>>();
                for (const row of rows) {
                    const held = byApp.get(row.scopeId) ?? new Map<string, string>();
                    held.set(row.key, row.value ?? "");
                    byApp.set(row.scopeId, held);
                }
                return byApp;
            })
    ]);

    return installs.map((install) => {
        const app = install.applicationId ? (appOf.get(install.applicationId) ?? null) : null;
        const config = readInstallConfig(install.config);
        const hostname = typeof config.hostname === "string" ? config.hostname : null;
        const running = app?.desiredState === "running";
        const env = app
            ? (settings.get(app.id) ?? new Map<string, string>())
            : new Map<string, string>();
        const uptime = readServerUptime(install.config);
        const slots = Number.parseInt(env.get(SLOTS_VAR) ?? "", 10);
        const game = gameOfServer(install.catalogId);
        return {
            id: install.id,
            name: install.name,
            catalogId: install.catalogId,
            catalogName: findApp(install.catalogId)?.name ?? install.catalogId,
            game: game?.id ?? null,
            applicationId: install.applicationId,
            serverName: install.targetId ? (targetName.get(install.targetId) ?? null) : null,
            running,
            // The setting, or what the install recorded when it was created for a
            // game that keeps its slot count in a file rather than in the
            // environment. FiveM is that game.
            slots: Number.isFinite(slots)
                ? slots
                : typeof config.slots === "number"
                  ? config.slots
                  : null,
            release: releaseOf(config, env.get(RELEASE_VAR)),
            // `PAPER` as somebody writes it, from the same catalog the picker
            // offers - so NeoForge is not filed under "Neoforge" and a server
            // running something this build has never heard of is still nameable.
            software: (env.get(SOFTWARE_VAR) ?? "").trim()
                ? softwareLabel(env.get(SOFTWARE_VAR))
                : null,
            edition: game?.id === "minecraft" ? editionOf(install.catalogId) : null,
            crossplay: hasCrossplay(env.get(CROSSPLAY_VAR)),
            lastOnlineAt: uptime.lastOnlineAt,
            onlineSince: uptime.onlineSince,
            address: app
                ? gameServerAddress({
                      hostname,
                      portless: config.portless === true,
                      ip: hostname
                          ? null
                          : app.target.kind === "local" || !app.target.hostId
                            ? lanIp
                            : (hosts.get(app.target.hostId) ?? null),
                      port:
                          pinnedHostPort(app.sourceConfig) ??
                          hostPortForApp(publishedSubject(app, isolated))
                  })
                : null,
            message: app
                ? running
                    ? null
                    : gameMessage("games", "lib.stopped")
                : gameMessage("games", "lib.settingUp")
        };
    });
}

/**
 * The release the server actually runs.
 *
 * The resolved release the install recorded when it was built, and the setting only
 * when there is no record - a server created before Polaris wrote that down. The
 * setting is very often the literal `LATEST`, which names no release and is not
 * worth printing as one.
 */
function releaseOf(config: InstallConfig, setting: string | undefined): string | null {
    const recorded = typeof config[RELEASE_KEY] === "string" ? (config[RELEASE_KEY] as string) : null;
    return concreteRelease(recorded, setting);
}

/** The port the install pinned for this application, when it pinned one. An
 *  unreadable config pins nothing; the derived port still applies. */
function pinnedHostPort(sourceConfig: string): number | null {
    try {
        const parsed = JSON.parse(sourceConfig) as { hostPort?: unknown };
        return typeof parsed.hostPort === "number" ? parsed.hostPort : null;
    } catch {
        return null;
    }
}

/** What the published port is derived from: the release for a server deployed in
 *  isolation, the application itself for one deployed over its predecessor. */
function publishedSubject(
    app: { id: string; currentDeploymentId: string | null },
    isolated: ReadonlySet<string>
): string {
    return app.currentDeploymentId && isolated.has(app.currentDeploymentId)
        ? app.currentDeploymentId
        : app.id;
}

/**
 * Who is on each of the owner's servers.
 *
 * One round trip into every running container, so it is deliberately apart from
 * the facts: it is what the list waits on, and nothing else should. A server that
 * is stopped is not asked at all, and one that refuses is a row that says so
 * rather than a list that fails.
 *
 * Every screen that shows who is playing reads this one function - the list, both
 * game panels, and the watcher behind the live stream - so none of them can be
 * showing a different answer to the same question at the same moment.
 */
export async function listGameServerPresence(
    ownerId: string,
    alsoIds: readonly string[] = [],
    /** Only these servers, for a screen that is about one of them. Reading a
     *  server costs a command inside its container, so a page watching one must
     *  not be the reason the other five are asked every few seconds. */
    only?: readonly string[]
): Promise<ServerPresence[]> {
    const servers = await listGameServerFacts(ownerId, alsoIds, only);
    // Every Minecraft server that will be asked is resolved in one pass, rather
    // than each resolving itself - this runs every few seconds for as long as
    // anybody is watching. One that does not resolve here resolves on its own,
    // which is what produces the sentence saying why.
    const minecraft = await resolveInstalls(
        ownerId,
        servers
            .filter(
                (server) => server.running && server.applicationId && server.game === "minecraft"
            )
            .map((server) => server.id)
    ).catch(() => new Map<string, MinecraftInstall>());
    return Promise.all(
        servers.map((server) => readPresence(ownerId, server, minecraft.get(server.id)))
    );
}

async function readPresence(
    ownerId: string,
    server: GameServerFacts,
    /** The Minecraft install, already resolved along with the rest. */
    resolved?: MinecraftInstall
): Promise<ServerPresence> {
    if (!server.running || !server.applicationId) {
        return {
            id: server.id,
            answering: false,
            // A server Polaris was told to stop is not a server nobody could
            // reach: the stop is the answer. Only one that has never been
            // deployed leaves this unknown, because there is no container to
            // have an opinion about.
            containerRunning: server.applicationId ? false : null,
            online: 0,
            max: 0,
            players: [],
            message: server.message,
            crashLoop: null
        };
    }
    // Each game is asked in its own language - Minecraft over rcon-cli, ARK
    // through arkmanager, FiveM over the documents it publishes - and all of them
    // answer the same shape, because the row that renders it is one row.
    // Hytale has no console or query Polaris can ask who is on, so the honest
    // answer is the one the deployment already knows: whether the container is up.
    // A zero here would read as "nobody is playing", which is a different claim
    // and one nothing has checked.
    if (server.game === "hytale") {
        return {
            id: server.id,
            answering: server.running,
            containerRunning: server.applicationId ? server.running : null,
            online: 0,
            max: server.slots ?? 0,
            players: [],
            message: null,
            crashLoop: null
        };
    }
    if (server.game === "fivem") {
        const live = await getFivemPlayers(ownerId, server.id).catch((caught: unknown) => ({
            answering: false,
            containerRunning: null,
            players: [],
            max: 0,
            message:
                caught instanceof Error ? caught.message : gameMessage("games", "lib.notAnswering"),
            crashLoop: null
        }));
        return {
            id: server.id,
            answering: live.answering,
            containerRunning: live.containerRunning,
            online: live.players.length,
            // What the running server says it holds, and the recorded slot count
            // for one that is not up - the number is not unknown just because
            // nobody is there to ask.
            max: live.max || (server.slots ?? 0),
            players: live.players.map((player) => ({
                name: player.name,
                // What a rule about them can be written against, which is never
                // the name they chose.
                id: primaryIdentifier(player)
            })),
            message: live.message,
            crashLoop: live.crashLoop
        };
    }
    if (server.game === "ark") {
        const ark = await getArkPlayers(ownerId, server.id).catch((caught: unknown) => ({
            answering: false,
            containerRunning: null,
            players: [],
            message:
                caught instanceof Error ? caught.message : gameMessage("games", "lib.notAnswering"),
            crashLoop: null
        }));
        return {
            id: server.id,
            answering: ark.answering,
            containerRunning: ark.containerRunning,
            online: ark.players.length,
            // ARK does not report its own cap over RCON, so the setting is the
            // only number there is - and the list already reads it.
            max: server.slots ?? 0,
            players: ark.players.map((player) => ({ name: player.name, id: player.steamId })),
            message: ark.message,
            crashLoop: ark.crashLoop
        };
    }
    const live = await getServerPlayers(ownerId, server.id, resolved).catch((caught: unknown) => ({
        answering: false,
        containerRunning: null,
        players: { online: 0, max: 0, players: [] },
        message:
            caught instanceof Error ? caught.message : gameMessage("games", "lib.notAnswering"),
        crashLoop: null
    }));
    return {
        id: server.id,
        answering: live.answering,
        containerRunning: live.containerRunning,
        online: live.players.online,
        max: live.players.max,
        // A Minecraft name is the identity, so there is no second id to carry.
        players: live.players.players.map((name) => ({ name, id: null })),
        message: live.message,
        crashLoop: live.crashLoop
    };
}

/** The same reading for the callers that only print names. */
export async function listGameServerLive(
    ownerId: string,
    alsoIds: readonly string[] = []
): Promise<GameServerLive[]> {
    return (await listGameServerPresence(ownerId, alsoIds)).map(withNamesOnly);
}

export function withNamesOnly(presence: ServerPresence): GameServerLive {
    return { ...presence, players: presence.players.map((player) => player.name) };
}

/**
 * The machines a server can go on, and what each has left.
 *
 * Two numbers, because they answer different questions. What the machine has
 * free right now is measured (over SSH for a connected server, from the host this
 * process runs on for the local one) and moves. What its game servers are already
 * promised is Polaris' own bookkeeping and does not: it is the sum of the heaps
 * handed out, which is what actually decides whether the next server fits.
 *
 * @param probe Whether to go and ask each connected machine. Measuring costs an
 *              SSH session per machine, and an unreachable one costs the whole
 *              probe timeout - which is why the create dialog asks for the list
 *              without it first. Unprobed, a machine reports whatever was last
 *              measured recently enough to be worth showing, and nothing when
 *              there is none: the list of machines is the same either way, so the
 *              choice can be made while the figures are still arriving.
 */
export async function listGameMachines(ownerId: string, probe = true): Promise<GameMachine[]> {
    const hosts = await listHosts(ownerId);
    const committed = await committedMemoryByTarget(ownerId);
    const remote = await Promise.all(
        hosts.map(async (host) => ({
            id: host.id,
            name: host.name,
            ...machineFigures(
                probe
                    ? await getServerMetrics(host.id, ownerId).catch(() => null)
                    : ((await peekServerMetrics(host.id))?.metrics ?? null)
            ),
            committedMb: committed.get(host.id) ?? 0
        }))
    );
    return [localGameMachine(committed), ...remote];
}

/** The machine Polaris runs on. The web runs in a container that shares the
 *  host's memory accounting, so these are the machine's figures unless it was
 *  given a limit of its own. */
function localGameMachine(committed: ReadonlyMap<string, number>): GameMachine {
    return {
        id: "local",
        name: gameMessage("games", "lib.localMachine"),
        memoryTotalBytes: totalmem(),
        memoryFreeBytes: freemem(),
        committedMb: committed.get("local") ?? 0
    };
}

/** Whatever the machine has free, from a reading taken one way or the other. */
function machineFigures(
    metrics: { memoryTotalBytes: number | null; memoryUsedBytes: number | null } | null
): Pick<GameMachine, "memoryTotalBytes" | "memoryFreeBytes"> {
    const total = metrics?.memoryTotalBytes ?? null;
    const used = metrics?.memoryUsedBytes ?? null;
    return {
        memoryTotalBytes: total,
        memoryFreeBytes: total !== null && used !== null ? total - used : null
    };
}

/** The largest page of machines the create dialog is handed. */
export const GAME_MACHINE_PAGE = 50;

/**
 * The machines a game server can run on, a page at a time: the owner's servers
 * searched by name on the server, with the machine Polaris runs on first on the
 * first page while the search matches it. Unmeasured - each carries the last
 * reading taken recently enough to show - so a page costs one query, never an
 * SSH session per machine.
 */
export async function gameMachinePage(
    ownerId: string,
    request: { query: string; cursor: string | null; ids?: readonly string[] }
): Promise<{ items: GameMachine[]; next: string | null }> {
    const ids = request.ids?.filter((id) => id !== "local");
    const page =
        ids && ids.length === 0
            ? { items: [], next: null }
            : await readServerOptions(ownerId, {
                  query: request.query,
                  cursor: request.cursor,
                  limit: GAME_MACHINE_PAGE,
                  ids,
                  filter: {}
              });
    const committed = await committedMemoryByTarget(ownerId);
    const remote = await Promise.all(
        page.items.map(async (server) => ({
            id: server.id,
            name: server.name,
            ...machineFigures((await peekServerMetrics(server.id))?.metrics ?? null),
            committedMb: committed.get(server.id) ?? 0
        }))
    );
    const local = localGameMachine(committed);
    const wantsLocal =
        request.cursor === null &&
        (request.ids
            ? request.ids.includes("local")
            : local.name.toLowerCase().includes(request.query.toLowerCase()));
    return { items: wantsLocal ? [local, ...remote] : remote, next: page.next };
}

/**
 * One machine, measured: what the create dialog shows under the machine
 * chosen. Only that machine is asked, so an unreachable one elsewhere costs
 * nothing. Null for a machine that is not the owner's.
 */
export async function measuredGameMachine(
    ownerId: string,
    machineId: string
): Promise<GameMachine | null> {
    const committed = await committedMemoryByTarget(ownerId);
    if (machineId === "local") return localGameMachine(committed);
    const [found] = (await gameMachinePage(ownerId, { query: "", cursor: null, ids: [machineId] }))
        .items;
    if (!found) return null;
    const metrics = await getServerMetrics(found.id, ownerId).catch(() => null);
    return { ...found, ...machineFigures(metrics) };
}

/** Megabytes of heap this owner's game servers have been given, per machine. */
async function committedMemoryByTarget(ownerId: string): Promise<Map<string, number>> {
    const installs = await prisma.installedApp.findMany({
        where: { ownerId, status: { not: "removed" }, applicationId: { not: null } },
        select: { catalogId: true, applicationId: true, targetId: true, config: true }
    });
    const games = installs.filter((install) => isGameServerApp(install.catalogId));
    if (games.length === 0) return new Map();

    const targets = await prisma.deployTarget.findMany({
        where: {
            id: { in: games.map((game) => game.targetId).filter((id): id is string => id !== null) }
        },
        select: { id: true, kind: true, hostId: true }
    });
    const machineOf = new Map(
        targets.map((target) => [
            target.id,
            target.kind === "host" && target.hostId ? target.hostId : "local"
        ])
    );

    const vars = await prisma.envVar.findMany({
        where: {
            scopeType: "application",
            scopeId: { in: games.map((game) => game.applicationId as string) },
            key: "MEMORY"
        },
        select: { scopeId: true, value: true }
    });
    const memoryOf = new Map(vars.map((row) => [row.scopeId, parseMemoryMb(row.value ?? "")]));

    const byMachine = new Map<string, number>();
    for (const game of games) {
        const machine = game.targetId ? (machineOf.get(game.targetId) ?? "local") : "local";
        // A heap when the game has one to hand out, and what the install expects it
        // to use when it does not: ARK is given no memory limit, it simply grows to
        // around six gigabytes - and a machine already running two of them must not
        // read as empty on the form deciding where the third goes.
        const declared = readInstallConfig(game.config).memoryMb;
        const megabytes =
            memoryOf.get(game.applicationId as string) ||
            (typeof declared === "number" ? declared : 0);
        byMachine.set(machine, (byMachine.get(machine) ?? 0) + megabytes);
    }
    return byMachine;
}

/**
 * "2G", "2560M" or a bare number of megabytes, as megabytes.
 *
 * `8GB` is read too, though nothing writes it any more: the settings form corrects
 * that spelling into `8G` before storing it, but rows written before it did are
 * still in the database. Refusing them here does not report a problem, it silently
 * bills that server at zero against the machine's memory - which is how a host ends
 * up promised more heap than it has.
 */
export function parseMemoryMb(value: string): number {
    const match =
        /^(\d+(?:\.\d+)?)\s*([gm])b?$/i.exec(value.trim()) ??
        /^(\d+(?:\.\d+)?)$/.exec(value.trim());
    if (!match) return 0;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) return 0;
    return match[2]?.toLowerCase() === "g" ? Math.round(amount * 1024) : Math.round(amount);
}

/**
 * Hand every running server the addresses the firewall blocks.
 *
 * A blocklist that only applies where somebody pressed a button is not a
 * blocklist, so this is the pass that makes it true everywhere: it walks the
 * owner's game servers and bans on each what it has not banned yet. Best effort
 * per server - one that is still starting is skipped, not fatal - and it reports
 * what it did so the caller can log it.
 */
export async function syncFirewallBans(
    ownerId: string
): Promise<{ servers: number; banned: number; kicked: number; allowed: number }> {
    const installs = await prisma.installedApp.findMany({
        where: { ownerId, status: { not: "removed" } },
        select: { id: true, catalogId: true, config: true }
    });
    let servers = 0;
    let banned = 0;
    let kicked = 0;
    /** Players an ARK server was finally told it may let in. */
    let allowed = 0;
    for (const install of installs) {
        if (!isGameServerApp(install.catalogId)) continue;
        // An ARK server is driven by none of what follows - it has no ban command,
        // no whitelist file and no decision queue. What it does have is an allow
        // list that was written down while the server was still installing thirty
        // gigabytes, and this walk is what finally hands it over. Without it a
        // server created closed stays closed to the person who created it.
        if (gameOfServer(install.catalogId)?.id === "ark") {
            servers += 1;
            allowed += await applyAllowList(ownerId, install.id).catch(() => 0);
            // The settings it was created with are in the same position as the
            // allow list: written down before there was a server, and handed over
            // by whichever of the two walks reaches it first.
            await applyPendingArkRules(ownerId, install.id).catch(() => 0);
            // It does have timeouts, though - Polaris' own, built on the ban it
            // does have - and this walk is what comes back to lift them.
            await sweepArkTimeouts(ownerId, install.id).catch(() => 0);
            continue;
        }
        // FiveM has no ban command and no whitelist of its own, so all three of
        // those live on Polaris' side and are handed to the small resource it
        // installs into the server. This walk is what hands them over - and, on a
        // server that has just been created, what gives it everything it was
        // created with in the first place.
        // Hytale has no ban list, no whitelist and no console of its own that
        // Polaris can reach, so there is nothing here to hand it. Skipped rather
        // than left to fall into the Minecraft walk below, which would ask an
        // RCON that is not there.
        if (gameOfServer(install.catalogId)?.id === "hytale") continue;
        if (gameOfServer(install.catalogId)?.id === "fivem") {
            servers += 1;
            await applyPendingSetup(ownerId, install.id).catch(() => false);
            allowed += await applyFivemAccess(ownerId, install.id).catch(() => 0);
            banned += await applyFivemFirewallBans(ownerId, install.id).catch(() => 0);
            // A ban with an end is only a timeout if something comes back to lift
            // it. This is that something.
            await sweepFivemBans(ownerId, install.id).catch(() => 0);
            continue;
        }
        // Bedrock has no ban command at all, so there is nothing to hand it.
        if (editionOf(install.catalogId) === "bedrock") continue;
        // The world rules set from Polaris while the server was off, handed over
        // whether or not anybody has the rules screen open. One indexed query
        // when there is nothing waiting.
        await applyPendingRules(ownerId, install.id).catch(() => undefined);
        // A OneBlock server's plugin does nothing until it is told where the first
        // block goes; this is the console visit that tells it, once.
        await import("./minecraft/oneblock-service")
            .then((service) => service.applyOneBlockSetup(ownerId, install.id, install.config))
            .catch(() => undefined);
        // A Lucky Block Race server gets its course and referee, once.
        await import("./minecraft/lucky-race-service")
            .then((service) => service.applyLuckyRaceSetup(ownerId, install.id, install.config))
            .catch(() => undefined);
        // A server whose map or blueprint runs on command blocks, made before the
        // template turned them on, gets the variable once; it applies on the next
        // start, never by restarting the server here.
        await import("./minecraft/blueprint-env-service")
            .then((service) => service.applyCommandBlocks(ownerId, install.id, install.config))
            .catch(() => undefined);
        // A Shrinking world server's border grows from 0,0, so its spawn is moved
        // there, once, or a first join lands outside the border and dies.
        await import("./minecraft/shrinking-world-service")
            .then((service) => service.applyShrinkingWorldSpawn(ownerId, install.id, install.config))
            .catch(() => undefined);
        // A server on the Skyblock 2.1 map gets the islands the map is missing,
        // put into its sky once, with nobody stopping it.
        await import("./minecraft/skyblock-islands-service")
            .then((service) => service.applySkyblockIslands(ownerId, install.id, install.config))
            .catch(() => undefined);
        const applied = await applyFirewallBans(ownerId, install.id).catch(() => null);
        if (applied === null) continue;
        servers += 1;
        banned += applied;
        // A timeout is a ban with an end, and this walk is the thing that comes
        // back to lift it. Without it a ten-minute cool-off is a permanent ban.
        await sweepTimeouts(ownerId, install.id).catch(() => 0);
        // The same walk carries the player list, which is the half of the firewall
        // the game itself cannot hold: a name is only let in from its own address.
        const access = await enforcePlayerAddresses(ownerId, install.id).catch(() => null);
        kicked += access?.kicked.length ?? 0;
        // An existing server moves onto the shared port only once the router has been
        // seen answering for it by name; until then its SRV record stays.
        await adoptRoutedAddress(ownerId, install.id).catch(() => false);
        // Who is on is read once and used twice: a decision waiting for one of
        // them, and a copy of what each is carrying so the bag can still be read
        // after they log off.
        const online = await getServerPlayers(ownerId, install.id)
            .then((status) => (status.answering ? status.players.players : []))
            .catch(() => [] as string[]);
        if (online.length > 0) {
            await drainQueue(ownerId, install.id, online).catch(() => null);
            await sweepInventorySnapshots(ownerId, install.id, online).catch(() => 0);
        }
    }
    return { servers, banned, kicked, allowed };
}

/**
 * The game server backing a deployed application, when it is one.
 *
 * The firewall picks its scope from the deploy tree, where a game server is an
 * ordinary service - so this is how that screen finds out it is looking at
 * something whose rules are not HTTP rules at all.
 */
export async function gameServerForApplication(
    ownerId: string,
    applicationId: string
): Promise<{ installedAppId: string; name: string; game: GameId | null } | null> {
    const install = await prisma.installedApp.findFirst({
        where: { ownerId, applicationId, status: { not: "removed" } },
        select: { id: true, name: true, catalogId: true }
    });
    if (!install || !isGameServerApp(install.catalogId)) return null;
    return {
        installedAppId: install.id,
        name: install.name,
        game: gameOfServer(install.catalogId)?.id ?? null
    };
}

/** Every game server's published ports, for the screens that ask an operator to
 *  open them. */
export async function listGamePorts(): Promise<GamePortRow[]> {
    const installs = await prisma.installedApp.findMany({
        where: { status: { not: "removed" } },
        select: { id: true, name: true, catalogId: true, applicationId: true, config: true }
    });
    const games = installs.filter((install) => isGameServerApp(install.catalogId));
    // Their applications in one query rather than one per row: whether each is
    // meant to be up decides which ports are worth knocking on at all, and the
    // stored source config holds the ports themselves.
    const apps = new Map(
        (
            await prisma.application.findMany({
                where: { id: { in: presentIds(games.map((game) => game.applicationId)) } },
                select: { id: true, desiredState: true, sourceConfig: true }
            })
        ).map((app) => [app.id, app])
    );
    const rows = games.map((install) => {
        const confirmedAt = reachConfirmedAt(install.config);
        const app = install.applicationId === null ? undefined : apps.get(install.applicationId);
        return {
            installedAppId: install.id,
            name: install.name,
            ports: app ? portsFromSourceConfig(app.sourceConfig) : [],
            confirmed: confirmedAt !== null,
            confirmedAt,
            running: app?.desiredState === "running"
        };
    });
    return rows.filter((row) => row.ports.length > 0);
}

/**
 * Knock on every unproven game port whose server is up, and record the ones that
 * answer.
 *
 * The same pass the two screens make while somebody is watching them, on a timer
 * so that nobody has to be. The panel promises Polaris marks the port done by
 * itself the moment it answers from outside, and until this existed that promise
 * held only for as long as a tab was open on it: a server created in the evening
 * and left to generate its world was still "not confirmed" in the morning, having
 * been reachable for eight hours.
 *
 * Only a running server is knocked on, and `probeReach` refuses to knock twice
 * inside its own rate limit - so this costs one connection per unproven server and
 * nothing at all once they are proven.
 */
export async function sweepGameReach(): Promise<{ pending: number; proven: number }> {
    // Page by page through the running servers, so a hosting deployment is walked
    // in bounded reads instead of loaded whole.
    let pending = 0;
    let proven = 0;
    let after: GamePortsQuery["after"] = null;
    for (;;) {
        const page = await gamePortsPage({ q: "", status: "running", sort: "name", limit: SWEEP_PAGE, after });
        const due = page.rows.filter((server) => !server.confirmed && server.running);
        pending += due.length;
        proven += (await probeReach(due)).length;
        if (!page.next) return { pending, proven };
        after = page.next;
    }
}

/** How many servers one step of the reach sweep reads. */
const SWEEP_PAGE = 200;

interface GamePortSqlRow {
    id: string;
    name: string;
    config: string;
    applicationId: string | null;
    createdAt: Date;
    sourceConfig: string | null;
    desiredState: string | null;
}

/**
 * One page of game servers, filtered, searched and ordered in the database.
 *
 * Keyset on (name, id) or (createdAt, id), the two orders the InstalledApp
 * indexes keep, and one row more than asked for to know whether a next page
 * exists - never a COUNT over the table. The application is joined rather than
 * read per row, so a page is one round trip whatever its size.
 */
export async function gamePortsPage(
    query: GamePortsQuery
): Promise<{ rows: GamePortRow[]; next: GamePortsQuery["after"] }> {
    const catalogIds = gameServerCatalogIds();
    if (catalogIds.length === 0) return { rows: [], next: null };
    const newest = query.sort === "newest";
    const search = query.q === "" ? Prisma.empty : Prisma.sql`AND i."name" ILIKE ${likePattern(query.q)} ESCAPE '\\'`;
    const state =
        query.status === "running"
            ? Prisma.sql`AND a."desiredState" = 'running'`
            : query.status === "stopped"
              ? Prisma.sql`AND a."desiredState" <> 'running'`
              : Prisma.empty;
    const after = !query.after
        ? Prisma.empty
        : newest
          ? Prisma.sql`AND (i."createdAt", i."id") < (${new Date(query.after.key)}, ${query.after.id}::uuid)`
          : Prisma.sql`AND (i."name", i."id") > (${query.after.key}, ${query.after.id}::uuid)`;
    const order = newest
        ? Prisma.sql`ORDER BY i."createdAt" DESC, i."id" DESC`
        : Prisma.sql`ORDER BY i."name" ASC, i."id" ASC`;
    const rows = await prisma.$queryRaw<GamePortSqlRow[]>`
        SELECT i."id", i."name", i."config", i."applicationId", i."createdAt",
               a."sourceConfig", a."desiredState"
        FROM "InstalledApp" i
        JOIN "Application" a ON a."id" = i."applicationId"
        WHERE i."catalogId" IN (${Prisma.join(catalogIds)})
          AND i."status" <> 'removed'
          ${search} ${state} ${after}
        ${order}
        LIMIT ${query.limit + 1}`;
    const shown = rows.slice(0, query.limit);
    const last = shown[shown.length - 1];
    const next =
        rows.length > query.limit && last
            ? { key: newest ? last.createdAt.toISOString() : last.name, id: last.id }
            : null;
    return {
        rows: shown
            .map((row) => {
                const confirmedAt = reachConfirmedAt(row.config);
                return {
                    installedAppId: row.id,
                    name: row.name,
                    ports: portsFromSourceConfig(row.sourceConfig),
                    confirmed: confirmedAt !== null,
                    confirmedAt,
                    running: row.desiredState === "running"
                };
            })
            .filter((row) => row.ports.length > 0),
        next
    };
}

/** A search typed as a LIKE pattern, with its wildcards taken literally. */
function likePattern(search: string): string {
    return `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Whether any game server exists at all, by the cheapest read that can say so. */
async function anyGameServer(): Promise<boolean> {
    const found = await prisma.installedApp.findFirst({
        where: { catalogId: { in: gameServerCatalogIds() }, status: { not: "removed" } },
        select: { id: true }
    });
    return found !== null;
}

export type { GamePortRow, GamePortsReading };

/**
 * The whole of what the Domains card shows, in one read.
 *
 * Shared with the endpoint that card polls, so the first paint and every refresh
 * afterwards are built the same way - a card that says one thing on load and
 * another a second later would be reporting the refresh, not the network.
 *
 * `probe` is off for a render and on for a poll: knocking on a closed port waits
 * out a timeout, and an admin page must not be held open by it.
 */
export async function readGamePorts(probe = false): Promise<GamePortsReading> {
    const [servers, { environment }, lanIp, policy, blocks] = await Promise.all([
        listGamePorts(),
        getLocalEnvironment().catch(() => ({ environment: "unknown" as const })),
        getHostLanIp().catch(() => null),
        getPortPolicy(),
        getPortBlocks()
    ]);
    return adviseOn(servers, probe, environment, lanIp, policy, blocks);
}

/** The reading for a set of rows: knocks on the running, unproven ones when asked,
 *  then the advice for whatever is still unproven. */
async function adviseOn(
    servers: readonly GamePortRow[],
    probe: boolean,
    environment: Parameters<typeof gameReachAdvice>[0],
    lanIp: string | null,
    policy: GamePortsReading["policy"],
    blocks: GamePortsReading["blocks"]
): Promise<GamePortsReading> {
    // Only a running server is knocked on. One that is stopped would refuse the
    // knock because there is nothing behind its port, and that refusal is
    // indistinguishable from a router that never forwarded it.
    const proven = probe
        ? new Set(await probeReach(servers.filter((server) => !server.confirmed && server.running)))
        : new Set<string>();
    const rows =
        proven.size === 0
            ? servers
            : servers.map((server) =>
                  proven.has(server.installedAppId)
                      ? { ...server, confirmed: true, confirmedAt: new Date().toISOString() }
                      : server
              );
    const unproven = rows.filter((server) => !server.confirmed);
    const pending = unproven.filter((server) => server.running);
    // Whether any of the unproven servers is even up. Without it the card told the
    // operator to forward a port whenever a server happened to be starting, which
    // is exactly when it has nothing to say about the router at all.
    const listening =
        pending.length === 0
            ? null
            : await probeListening(
                  pending.flatMap((server) => server.ports),
                  lanIp
              ).catch(() => null);
    return {
        servers: rows,
        // Nothing running and something unproven is the one case the advice below
        // cannot speak to: it would read the stopped server's silence as the
        // router's, and send an operator to open a port that is already open.
        advice:
            pending.length === 0 && unproven.length > 0
                ? gameStoppedAdvice(unproven.flatMap((server) => server.ports))
                : gameReachAdvice(
                      environment,
                      pending.flatMap((server) => server.ports),
                      pending.length === 0,
                      lanIp,
                      policy,
                      blocks,
                      listening,
                      await host.appsPortAdvice.relayAddress().catch(() => null)
                  ),
        lanIp,
        policy,
        blocks
    };
}

/**
 * One page of the Ports list with the advice for what is on it. Only the page's
 * running, unproven servers are knocked on, so a poll costs at most a page of
 * knocks however many servers the deployment runs.
 */
export async function readGamePortsPage(query: GamePortsQuery, probe = false): Promise<GamePortsPage> {
    const [page, { environment }, lanIp, policy, blocks] = await Promise.all([
        gamePortsPage(query),
        getLocalEnvironment().catch(() => ({ environment: "unknown" as const })),
        getHostLanIp().catch(() => null),
        getPortPolicy(),
        getPortBlocks()
    ]);
    const filtered = query.q !== "" || query.status !== "all" || query.after !== null;
    const any = page.rows.length > 0 || page.next !== null || (filtered && (await anyGameServer()));
    const reading = await adviseOn(page.rows, probe, environment, lanIp, policy, blocks);
    return { ...reading, next: page.next, any };
}
