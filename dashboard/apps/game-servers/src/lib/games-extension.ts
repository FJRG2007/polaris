/**
 * Game servers, as core sees it: the one object that answers every question the
 * dashboard asks of this app.
 *
 * Core never imports Game servers' modules; it asks the app extension registry,
 * and this is what is registered there. Everything the app does for a core
 * screen, a core job or a core pass is reached through here.
 */

import { gameMessage, gameMessageIn } from "./game-message";
import { host } from "@polaris/app-host";
import { gameJobTable } from "./games-jobs";
import { SOFTWARE_KEY } from "./minecraft/join-guard";
import type { AppHostTypes } from "@polaris/app-host";
import { minecraftImageFor, minecraftReleaseEnv } from "./minecraft/runtime";
import { isPluginLoader, loaderForType } from "./minecraft/modrinth";
import { GAME_SERVERS_APP_ID, gameOfServer, isGameManagerApp } from "@polaris/core";

const { isGameServerApp } = host.appsCatalog;
type AppExtension = AppHostTypes["AppExtension"];
type BackupSource = AppHostTypes["BackupSource"];

// Everything heavier is imported where it is used. This module is loaded with
// core's registry, so what it imports at the top is loaded by every core module
// that asks the registry anything - and the services behind a game server reach
// the database, the session and the container runtime.
const games = () => import("./games-service");

/** The slot kinds this app draws, which its client registry renders. */
export const GAME_SLOTS = {
    firewall: "firewall",
    home: "app-home",
    server: "server"
} as const;

/** The job table, whose bodies load their own modules when they run. */
function gameServerJobs() {
    return gameJobTable();
}

/**
 * The world backup source, loaded when the backup engine first uses it.
 *
 * Every method forwards to the real source, so the engine never waits on it
 * until a world is actually being copied.
 */
const worldSource = () =>
    import("./backups/minecraft").then((module) => module.minecraftWorldSource);
const lazyWorldSource: BackupSource = {
    kind: "minecraft-world",
    // What the backups console says about a world and may do with one: core
    // lists no app's kinds, so the app describes its own.
    info: {
        canRestore: true,
        // The container archives its own disk in seconds: the fast copy.
        supportsSourceLocal: true,
        discoverable: true,
        words: (locale) => ({
            label: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.label")),
            summary: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.summary")),
            inSentence: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.inSentence")),
            restoreNote: gameMessageIn(locale, gameMessage("games", "lib.worldBackup.restoreNote"))
        })
    },
    discover: async (ownerId) => (await worldSource()).discover(ownerId),
    resolveName: async (resource) => (await worldSource()).resolveName(resource),
    produce: async (resource) => (await worldSource()).produce(resource),
    produceInPlace: async (resource) => (await worldSource()).produceInPlace?.(resource) ?? null,
    readInPlace: async (resource, path) => {
        const source = await worldSource();
        if (!source.readInPlace) throw new Error(gameMessage("games", "lib.copyNotReadable"));
        return source.readInPlace(resource, path);
    },
    removeInPlace: async (resource, path) => (await worldSource()).removeInPlace?.(resource, path),
    restore: async (resource, body, metadata, actorId) => {
        const source = await worldSource();
        if (!source.restore) throw new Error(gameMessage("games", "lib.copyNotRestorable"));
        return source.restore(resource, body, metadata, actorId);
    }
};

export const gameServersExtension: AppExtension = {
    gamePings: async () => {
        const [slp, raknet, a2s] = await Promise.all([
            import("./minecraft/slp"),
            import("./minecraft/raknet"),
            import("./ark/a2s")
        ]);
        return {
            java: (host, port, timeoutMs, name) => slp.pingJava(host, port, timeoutMs, name),
            bedrock: (host, port, timeoutMs) => raknet.pingBedrock(host, port, timeoutMs),
            steam: (host, port, timeoutMs) => a2s.pingSteamQuery(host, port, timeoutMs)
        };
    },

    id: GAME_SERVERS_APP_ID,

    jobs: () => gameServerJobs(),

    backupSources: () => ({ "minecraft-world": lazyWorldSource }),

    // A Minecraft server runs the Java its release needs, which changes with the
    // release it is set to.
    releaseImage: minecraftImageFor,

    // Polaris's own RCON traffic stays out of the ops' chat, on servers installed
    // before that was a setting too.
    releaseEnv: minecraftReleaseEnv,

    pluginServer: (catalogId, env) => {
        if (!gameOfServer(catalogId)) return null;
        const loader = loaderForType(env.get(SOFTWARE_KEY) ?? "");
        return Boolean(loader && isPluginLoader(loader));
    },

    // A game server's world lives in memory between autosaves, and stopping or
    // redeploying destroys the container. Anything that is not a game server
    // has nothing to flush, and this costs it one query.
    beforeStop: async (ownerId, installedAppId) =>
        (await import("./games-flush")).flushGameWorld(ownerId, installedAppId),

    // Starting it again is somebody saying the crash it was stopped for has been
    // dealt with. If it has not, the health sweep says so within a minute.
    afterStart: async (installedAppId) =>
        (await import("./games-health")).clearCrashLoop(installedAppId),

    // Its game-server.started/stopped events, when one of its servers is switched from the install screen.
    afterPowerSwitched: async (ownerId, installedAppId, running) => {
        const { prisma } = await import("@polaris/db");
        const install = await prisma.installedApp
            .findUnique({ where: { id: installedAppId }, select: { catalogId: true } })
            .catch(() => null);
        if (!install || !isGameServerApp(install.catalogId)) return;
        await host.automations.announceGameServer(ownerId, installedAppId, running);
    },

    // A server that took Symbiote on before it moved behind the pack link still
    // lists the old address, which no longer answers.
    onBoot: () => {
        // A copy is a task of this process; one found part-way at boot never
        // finishes, so it is marked so and the server it stopped is started again.
        void import("./duplicate-service")
            .then((service) => service.recoverInterruptedCopies())
            .catch((error) =>
                console.error("polaris: interrupted server copies could not be recovered:", error)
            );
        // Visits stored under a rank's symbol before `list` was read through
        // team prefixes go back to the player they were, or away.
        void import("./minecraft/visit-names-repair")
            .then((repair) => repair.repairRankSymbolVisits())
            .catch((error) =>
                console.error("polaris: phantom player visits could not be repaired:", error)
            );
        void import("./minecraft/symbiote-service")
            .then((service) => service.moveSymbioteLinks())
            .catch((error) => console.error("polaris: Symbiote links could not be moved:", error));
    },

    // A server this app stopped for looping, found running: somebody brought it
    // back, so it is running again rather than stopped a second time.
    adoptsRunningService: async (ownerId, applicationId) =>
        (await import("./games-health")).adoptsRunningService(ownerId, applicationId),

    adopt: async (ownerId) => (await import("./game-install")).adoptGameServersApp(ownerId),

    relayChatMessage: async (message) =>
        (await import("./minecraft/chat-relay")).relayChatToMinecraft(message),

    chatRelayReady: async (userId) => (await import("./minecraft/chat-relay")).relayReady(userId),

    // The Minecraft channel (manifest/catalog/notificationChannels.json) can be
    // switched once a server knows which of its players is this account.
    notificationSettingReady: async (settingId, userId) =>
        settingId === "messagesInGame"
            ? (await import("./minecraft/chat-relay")).relayReady(userId)
            : true,

    chatRelayAccounts: async () =>
        (await import("./minecraft/playing-now")).accountsPlayingMinecraftNow(),

    // "Playing Minecraft" beside somebody's face, from the visits the activity
    // sweep already keeps - no server is asked.
    playingNow: async (userIds) =>
        (await import("./minecraft/playing-now")).playingMinecraftNow(userIds),

    // "Recent activity" on a profile, from the same visits and the same rule.
    playedRecently: async (userId, since, limit) =>
        (await import("./minecraft/playing-now")).playedMinecraftRecently(userId, since, limit),

    // The chat a Minecraft server is linked to: the badge on it, the commands
    // answered in it, and its messages shown to everybody playing.
    chatGameLinks: async (channelIds) =>
        (await import("./minecraft/chat-link-service")).chatGameLinks(channelIds),

    answerChatCommand: async (input) =>
        (await import("./minecraft/chat-link-service")).answerChatCommand(input),

    relayChannelMessage: async (message) =>
        (await import("./minecraft/chat-link-service")).relayChannelMessage(message),

    showsChatChannel: async (channelId) =>
        (await (await import("./minecraft/chat-link-service")).serversShowing(channelId)).size > 0,

    // The bans, timeouts and kicks on the players linked to an account, for its
    // Account standing page.
    // The hours behind its progress badge, counted when somebody's badges are.
    badgeValues: async (userId) => (await import("./badge-values")).gameServerBadgeValues(userId),
    gameSanctions: async (userId) => (await import("./sanctions-service")).sanctionsForUser(userId),

    // Somebody invited because they play here has just made their account.

    claimLink: async ({ userId, installedAppId, grantedById, link }) => {
        if (link.kind !== "gamePlayer") return;
        await (
            await import("./minecraft/player-invite")
        ).claimPlayerInvite({
            userId,
            installedAppId,
            grantedById,
            player: link.player,
            followSignIns: link.followSignIns
        });
    },

    gameServerSummaries: async (userId) => {
        const servers = await (await games()).listGameServerFacts(userId);
        const online = await (
            await import("./games-activity-service")
        ).readCurrentPlayers(servers.filter((server) => server.running).map((server) => server.id));
        return servers.map((server) => ({
            id: server.id,
            name: server.name,
            game: server.game,
            catalogName: server.catalogName,
            serverName: server.serverName,
            running: server.running,
            slots: server.slots,
            online: server.running ? (online.get(server.id) ?? null) : null
        }));
    },

    gameServerCard: async (ownerId, installedAppId) => {
        const server = await (await games()).gameServerFacts(ownerId, installedAppId);
        if (!server) return null;
        return {
            id: server.id,
            name: server.name,
            game: server.game,
            edition: server.edition,
            address: server.address,
            release: server.release,
            running: server.running
        };
    },

    gamePlayerJoinFrom: async (ownerId, installedAppId, player) =>
        (await import("./minecraft/player-notice")).joinFromFor(ownerId, installedAppId, player),

    forwardedPorts: async () => (await games()).listGamePorts(),

    readForwardedPorts: async (probe) => (await games()).readGamePorts(probe),

    readForwardedPortsPage: async (query, probe) => (await games()).readGamePortsPage(query, probe),

    firewallSlot: async (ownerId, applicationId) => {
        const game = await (await games()).gameServerForApplication(ownerId, applicationId);
        if (!game) return null;
        // Only Minecraft keeps a player list of names and addresses; the others
        // are pointed at their own page.
        const access =
            game.game === "minecraft"
                ? await import("./minecraft/player-access")
                      .then((access) =>
                          access
                              .listPlayerAccess(ownerId, game.installedAppId)
                              .then((view) =>
                                  access.forViewer(view, undefined, game.installedAppId)
                              )
                      )
                      .catch(() => null)
                : null;
        return {
            app: GAME_SERVERS_APP_ID,
            kind: GAME_SLOTS.firewall,
            props: { installedAppId: game.installedAppId, game: game.game, access }
        };
    },

    installedPanelSlot: async (install) => {
        if (isGameManagerApp(install.catalogId)) {
            return { app: GAME_SERVERS_APP_ID, kind: GAME_SLOTS.home, props: {} };
        }
        if (!isGameServerApp(install.catalogId)) return null;
        // Detail on a page whose job is to manage the install, so it may not take
        // the page down: a server that cannot be described is precisely the one
        // somebody came to stop or remove.
        const { gameContextFor } = await import("../screens/installed/game-context");
        const context = await gameContextFor(install).catch(() => null);
        return { app: GAME_SERVERS_APP_ID, kind: GAME_SLOTS.server, props: { context } };
    },

    // Its steps in the central automations engine: start, stop or restart a
    // server and send a console line, as the run-as account, by the same
    // standing the server pages read.
    automationNodes: async () => (await import("./automation-nodes")).gameServerAutomationNodes(),

    // What a connected assistant may do with the servers: see them and who is
    // on them, and - on the scope that says so - start, stop, restart and use
    // the console, by the same standing the server pages read.
    mcpTools: async () => (await import("./mcp-tools")).gameMcpTools(),

    // What a person reads for each of those tools, in their language.
    mcpToolLabels: async (locale) =>
        (await import("../../messages")).gameCatalogs.pick(locale, ["mcpTools"])
            .mcpTools as Readonly<Record<string, string>>,

    // How `polaris_search` finds the servers and a Minecraft server's events,
    // by the same standing.
    mcpSearch: async () => (await import("./mcp-search")).gameMcpSearch()
};
