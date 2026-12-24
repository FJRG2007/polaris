"use server";

/**
 * What the Minecraft panel can do to a server. Reads live on the app's own API
 * route (they are polled); everything here changes something, so it is gated on
 * the game-server permissions - moderating players and running the console are
 * different grants - validates its input against the same schemas the form uses,
 * and is recorded: banning a player is an administrative act, not a UI event.
 */

import { MAX_CONSOLE_LINE } from "../../lib/console-queue";
import { gameWords, issueText, messageText, schemaWords } from "../game-words";
import { gameOfServer, isModpackReference, routesByHostname } from "@polaris/core";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { clearCrashLoop } from "../../lib/games-health";
import { VERSION_SHAPE, loaderReleasedBy } from "../../lib/minecraft/loader-pin";
import { isModListKey } from "../../lib/minecraft/mods-restart";
import { markModsChanged } from "../../lib/minecraft/mods-restart-service";
import {
    pinInstalledLoader,
    readLoaderPin,
    readPackLoader,
    releaseLoaderOnce,
    chooseLoaderVersion,
    loaderVersionsFor,
    type LoaderPinView,
    type LoaderVersions
} from "../../lib/minecraft/loader-pin-service";
import { GAME_MODES } from "../../lib/minecraft/players";
import { MODERATION_VERBS, moderatePlayer } from "../../lib/minecraft/player-moderation";
import { runConsoleCommand } from "../../lib/games-operations";
import { findGameIdentity } from "../../lib/game-identity";
import { isAddressRule } from "../../lib/minecraft/access";
import { ITEM_ID_PATTERN } from "../../lib/minecraft/items";
import { stripFormatting } from "../../lib/minecraft/parse";
import type { SpigotPlugin } from "../../lib/minecraft/spiget";
import type { ModrinthProject } from "../../lib/minecraft/modrinth";
import type { PlayerStats } from "../../lib/games-activity";
import { formatProjectList, loaderForType } from "../../lib/minecraft/modrinth";
import { CLIENT_MODS_KEY } from "../../lib/minecraft/client-pack";
import { resetMinecraftServer } from "../../lib/games-reset";
import type { QueuedAction } from "../../lib/minecraft/queue";
import { parseMemoryMb } from "../../lib/games-service";
import {
    memoryCeilingMb,
    memoryMode,
    MEMORY_CEILING_KEY,
    MEMORY_MODE_KEY,
    type MemoryChange
} from "../../lib/minecraft/memory-plan";
import {
    applyPlannedMemory,
    MEMORY_KEY,
    planContextFor,
    plannedMemoryFor
} from "../../lib/games-memory";
import { MAX_TIMEOUT_MINUTES } from "../../lib/player-timeout";
import type { InventoryItem } from "../../lib/minecraft/inventory";
import { DIFFICULTIES, isDifficulty } from "../../lib/minecraft/rules";
import { setGameSchedule } from "../../lib/minecraft/schedule-service";
import { readMinecraftStats } from "../../lib/minecraft/stats-service";
import {
    guardForSave,
    joinGuardFor,
    joinGuardFits,
    PROJECTS_KEY,
    SOFTWARE_KEY
} from "../../lib/minecraft/join-guard";
import { setGameHostname, setGameRouted } from "../../lib/minecraft/address";
import { liftTimeout, timeoutPlayer } from "../../lib/minecraft/timeout-service";
import { EXPERIENCE_UNITS, MAX_EXPERIENCE } from "../../lib/minecraft/experience";
import { MAX_BACKUP_BYTES, MAX_KEEP_LAST } from "../../lib/minecraft/backup-policy";
import { readPlayerRecord, type PlayerRecord } from "../../lib/games-activity-service";
import { cancelAction, pendingFor, queueAction } from "../../lib/minecraft/queue-service";
import { isBackupName, isBiome, isLevelName, isLevelType } from "../../lib/minecraft/world";
import { parseDimension, parsePosition, type PlayerPosition } from "../../lib/minecraft/position";
import { resetMinecraftServerSchema, type ResetMinecraftServerInput } from "../../lib/games-schema";
import {
    MAX_IDLE_MINUTES,
    MIN_IDLE_MINUTES,
    WAKE_KEY,
    type GameSchedule
} from "../../lib/minecraft/schedule";
import {
    commonVersions,
    knownUnsupported,
    wantsLatest
} from "../../lib/minecraft/blueprint-version";
import { readPlayerInventory } from "../../lib/minecraft/inventory-service";
import {
    readRulesFor,
    recordDifficulty,
    storedRulesFor,
    rememberDifficulty,
    setWorldDifficulty,
    setWorldRule,
    type WorldRules
} from "../../lib/minecraft/rules-service";
import {
    clearSlot,
    enchantContextOf,
    giveToSlot,
    moveStack,
    recentlyGivenItems,
    transferStack
} from "../../lib/minecraft/item-service";
import { enchantmentSetSchema, type EnchantFormat } from "../../lib/minecraft/enchantments";
import {
    emptyPlayerInventory,
    enchantPlayerStack,
    givePlayerItems,
    isPlayerOnline,
    sendPlayerInventory,
    takePlayerItems
} from "../../lib/minecraft/item-operations";
import {
    applyFirewallBans,
    runServerCommand,
    setPlayerExperience,
    withServerContainer
} from "../../lib/minecraft/service";
import { editionFor } from "../../lib/console-run-service";
import { isRefusedReply } from "../../lib/minecraft/console-reply";
import * as playerAccess from "../../lib/minecraft/player-access";
import {
    createWorldBackup,
    deleteLevel,
    deleteWorldBackup,
    newWorld,
    restoreWorldBackup,
    setAsideVersionedConfig,
    setBackupPolicy,
    switchLevel
} from "../../lib/minecraft/world-service";
import { host } from "@polaris/app-host";

const { clientIp } = host.requestContext;
const { recordAudit } = host.auditService;
const { requirePermissionAny } = host.session;
const { applyWorldSchedule } = host.backupsManage;
const { requireGameServer } = host.appsInstallAccess;
const { userSessionAddresses } = host.sessionDirectory;
const { invitePlayer } = host.appsInstallSharing;
const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;
const { listEnvVars, setEnvVars } = host.envVarService;
const { writeContainerFile } = host.containerFilesService;
const { deployApplication, setApplicationRunning } = host.deployService;
const { envFormatHint, findApp, isAllowedEnvValue, normalizeEnvValue, tunableEnvVars } =
    host.appsCatalog;

/** A Minecraft (Java Edition) account name. */
const playerNameSchema = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{1,16}$/, schemaWords("games", "errors.playerNameRule"));

const moderationSchema = z.object({
    installedAppId: z.string().uuid(),
    action: z.enum(MODERATION_VERBS),
    player: playerNameSchema,
    /** Shown to the player being kicked or banned. */
    reason: z.string().trim().max(200).optional()
});

export type MinecraftModeration = z.infer<typeof moderationSchema>;

const gamemodeSchema = z.object({
    installedAppId: z.string().uuid(),
    /** Several at once, because the question is nearly always asked about a group -
     *  everyone building, or everyone who just arrived for an event. */
    players: z.array(playerNameSchema).min(1).max(50),
    mode: z.enum(GAME_MODES)
});

const consoleSchema = z.object({
    installedAppId: z.string().uuid(),
    line: z.string().trim().min(1).max(MAX_CONSOLE_LINE)
});

const settingsSchema = z.object({
    installedAppId: z.string().uuid(),
    values: z
        .array(z.object({ key: z.string().trim().min(1).max(128), value: z.string().max(4096) }))
        .max(64)
});

/**
 * Put one or several players into a game mode.
 *
 * Its own action rather than another moderation verb: every one of those is a
 * yes-or-no thing done to a name, and this one carries a value. Sent per player
 * rather than with a selector, so a name the server does not know fails on its own
 * instead of taking the rest of the group down with it.
 */
export async function setGamemodeAction(input: {
    installedAppId: string;
    players: readonly string[];
    mode: string;
}): Promise<{ applied?: number; error?: string }> {
    const parsed = gamemodeSchema.safeParse({ ...input, players: [...input.players] });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.moderate",
            parsed.data.installedAppId
        );
        let applied = 0;
        for (const player of parsed.data.players) {
            const done = await runServerCommand(access.ownerId, parsed.data.installedAppId, [
                "gamemode",
                parsed.data.mode,
                player
            ])
                .then(() => true)
                .catch(() => false);
            if (done) applied += 1;
        }
        await recordAudit({
            actorId: user.id,
            action: "minecraft.gamemode",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { mode: parsed.data.mode, players: parsed.data.players, applied }
        });
        return { applied };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

export async function moderatePlayerAction(
    input: MinecraftModeration
): Promise<{ output?: string; error?: string }> {
    const parsed = moderationSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.moderate",
            parsed.data.installedAppId
        );
        const output = await moderatePlayer(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data
        );
        await recordAudit({
            actorId: user.id,
            action: `minecraft.${parsed.data.action}`,
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.player }
        });
        return { output: output.trim() };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

/** A namespaced item id as the game writes it, with the namespace optional
 *  because `give Alice stone` is what an operator types. The pattern is the one
 *  the picker offers ids against, so the form cannot propose what this refuses. */
const itemIdSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(ITEM_ID_PATTERN, schemaWords("games", "errors.itemIdRule"));

/** Where to send somebody: another player, or three coordinates - each an
 *  absolute number or a `~` offset, which is how the game reads them. */
const destinationSchema = z.union([
    playerNameSchema,
    z
        .string()
        .trim()
        .regex(
            /^~?-?\d{1,7}(?:\.\d{1,3})?\s+~?-?\d{1,7}(?:\.\d{1,3})?\s+~?-?\d{1,7}(?:\.\d{1,3})?$/,
            "Coordinates look like 100 64 -220"
        )
]);

const giveSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    item: itemIdSchema,
    /** A total, not a stack. What arrives is stacks - 128 diamonds is two of
     *  them - and the ceiling is a bag's worth: 36 slots of 64 is everything a
     *  player can hold, and past that the rest is on the floor. */
    count: z.number().int().min(1).max(2304),
    /** Put on what is given, as the dialog's set. Absent for the plain item. */
    enchant: enchantmentSetSchema.optional()
});

const teleportSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    destination: destinationSchema
});

const timeoutSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    minutes: z.number().int().min(1).max(MAX_TIMEOUT_MINUTES),
    reason: z.string().trim().max(200).optional()
});

export type GiveItemInput = z.input<typeof giveSchema>;
export type TeleportInput = z.infer<typeof teleportSchema>;
export type TimeoutInput = z.infer<typeof timeoutSchema>;

/** Put items in a player's bag. */
export async function givePlayerItemAction(
    input: GiveItemInput
): Promise<{ output?: string; error?: string; queued?: true }> {
    const parsed = giveSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, item, count, enchant } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const done = await givePlayerItems(
            { ownerId: access.ownerId, installedAppId, actorId: user.id, player },
            item,
            count,
            enchant?.enchantments ?? []
        );
        return done.queued ? { queued: true } : { output: done.output };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

const experienceSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    mode: z.enum(["add", "remove", "set"]),
    amount: z.number().int().min(0).max(MAX_EXPERIENCE),
    unit: z.enum(EXPERIENCE_UNITS)
});

export type ExperienceInput = z.infer<typeof experienceSchema>;

/**
 * Give a player experience, take it away, or say what they are on.
 *
 * Only while they are on, unlike an item: the game changes a bar on a player who
 * is standing there, and there is nothing to write down for somebody who is not -
 * a level saved for later would have to be applied at a join, at which point it
 * is a different number than the one somebody meant.
 */
export async function setPlayerExperienceAction(
    input: ExperienceInput
): Promise<{ output?: string; error?: string }> {
    const parsed = experienceSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, mode, amount, unit } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const output = await setPlayerExperience(access.ownerId, installedAppId, {
            player,
            mode,
            amount,
            unit
        });
        await recordAudit({
            actorId: user.id,
            action: "minecraft.experience",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player, mode, amount, unit }
        });
        return { output };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

/** What was handed out on this server lately, for the palette to open on rather
 *  than on the whole catalog. Empty is an answer: a server nobody has given
 *  anything on has no recent items, and the picker falls back to the full list. */
export async function recentItemsAction(installedAppId: string): Promise<{ items: string[] }> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return { items: [] };
    try {
        await requireGameServer("games.read", parsed.data);
        return { items: await recentlyGivenItems(parsed.data) };
    } catch {
        return { items: [] };
    }
}

/** Move a player to another player, or to a place. */
export async function teleportPlayerAction(
    input: TeleportInput
): Promise<{ output?: string; error?: string }> {
    const parsed = teleportSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, destination } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        // Split here rather than in the schema so coordinates reach the server as
        // three arguments and a player name as one, which is what `tp` expects.
        const output = await runServerCommand(access.ownerId, installedAppId, [
            "tp",
            player,
            ...destination.split(/\s+/)
        ]);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.teleport",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player, destination }
        });
        return { output: output.trim() };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

/** What a bag reading is: live off the server, or the last copy Polaris kept. */
export interface InventoryReading {
    readonly items: InventoryItem[];
    /** True when the server was asked just now, false when this is the snapshot. */
    readonly live: boolean;
    /** When it was read, ISO 8601. On a live reading, now. Null when nothing was
     *  ever kept - an empty bag that is empty because nobody has looked, which
     *  is not the same as one that is empty because they are carrying nothing. */
    readonly takenAt: string | null;
    /** True when the bag was too big for one reply and had to be read a stack at a
     *  time. A round trip per stack, so what polls slows down rather than asking
     *  forty questions every two seconds. */
    readonly chunked?: boolean;
    /** Stacks the server named that could not be read whole. Shown rather than
     *  quietly missing from the grid. */
    readonly unreadable?: number;
    /** True when this is the snapshot because the server was too busy to answer
     *  in time, not because the player is away. */
    readonly busy?: boolean;
}

/**
 * What a player is carrying.
 *
 * Live while they are on the server, and the last copy Polaris kept when they are
 * not - which is most of the time this gets asked. Which of the two it is comes
 * back with it, because a bag from twenty minutes ago looks exactly like one from
 * this second and only one of them can be changed.
 */
export async function readPlayerInventoryAction(
    installedAppId: string,
    player: string
): Promise<{ reading?: InventoryReading; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), player: playerNameSchema })
        .safeParse({
            installedAppId,
            player
        });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    // The standing is checked on its own, before anything is read: a refusal
    // here must never fall through to the copy kept last.
    let ownerId: string;
    try {
        ownerId = (await requireGameServer("games.read", parsed.data.installedAppId)).access
            .ownerId;
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadTheInventory")
        };
    }
    try {
        const read = await readPlayerInventory(
            ownerId,
            parsed.data.installedAppId,
            parsed.data.player
        );
        if ("inventory" in read) return { reading: read.inventory };
        const words = await gameWords("minecraft");
        // Offline is the ordinary case here, not a fault, and quoting the
        // server's "No entity was found" at somebody reads as one. A server
        // without `/data` is a fact about its version, said plainly.
        switch (read.refusal.reason) {
            case "offline":
                return { error: words("errors.thisPlayerIsNotOn") };
            case "unsupported":
                return { error: words("errors.thisServerDoesNotHave") };
            case "unanswered":
                return {
                    error: read.refusal.said
                        ? words("errors.noInventoryAnswer", { said: read.refusal.said })
                        : words("errors.theServerDidNotAnswer")
                };
        }
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadTheInventory")
        };
    }
}

/**
 * Where a player is standing, and in which world.
 *
 * Two reads, and the world is the optional one: a server that answers the
 * coordinates and not the dimension has still answered the question that was
 * asked, and refusing the whole thing over the label would be worse than showing
 * coordinates without it.
 */
export async function readPlayerPositionAction(
    installedAppId: string,
    player: string
): Promise<{ position?: PlayerPosition; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), player: playerNameSchema })
        .safeParse({ installedAppId, player });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { access } = await requireGameServer("games.read", parsed.data.installedAppId);
        const output = await runServerCommand(access.ownerId, parsed.data.installedAppId, [
            "data",
            "get",
            "entity",
            parsed.data.player,
            "Pos"
        ]);
        const coordinates = parsePosition(stripFormatting(output));
        if (coordinates === null) {
            return {
                error: (await gameWords("minecraft"))("errors.theServerDidNotReport")
            };
        }
        const dimension = await runServerCommand(access.ownerId, parsed.data.installedAppId, [
            "data",
            "get",
            "entity",
            parsed.data.player,
            "Dimension"
        ]).then(
            (answer) => parseDimension(stripFormatting(answer)),
            () => null
        );
        return { position: { ...coordinates, dimension } };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadThePosition")
        };
    }
}

/**
 * Everything known about one player's time on this server.
 *
 * Two sources, and they answer different questions. Polaris's own record covers
 * every visit it has watched, with the times; the world's own statistics cover
 * everything the server has ever counted, including whatever happened before
 * Polaris was looking. Neither is a substitute for the other, and a missing one is
 * not an error - a young server has no statistics file yet, and a server Polaris
 * has only just met has no visits.
 */
export async function readPlayerRecordAction(
    installedAppId: string,
    player: string
): Promise<{ record?: PlayerRecord; stats?: PlayerStats | null; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), player: playerNameSchema })
        .safeParse({ installedAppId, player });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { access } = await requireGameServer("games.read", parsed.data.installedAppId);
        const [record, stats] = await Promise.all([
            // The account name is the identity here: Minecraft reports no second
            // id on its roster, so a visit is recorded under the name alone.
            readPlayerRecord(parsed.data.installedAppId, { name: parsed.data.player, id: null }),
            readMinecraftStats(access.ownerId, parsed.data.installedAppId, parsed.data.player)
        ]);
        return { record, stats };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadThisPlayer")
        };
    }
}

/** Ban a player for a while, and let Polaris lift it. */
export async function timeoutPlayerAction(
    input: TimeoutInput
): Promise<{ until?: string; error?: string }> {
    const parsed = timeoutSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, minutes, reason } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const entry = await timeoutPlayer(access.ownerId, installedAppId, player, minutes, reason);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.timeout",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player, minutes }
        });
        return { until: entry.until };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept")
        };
    }
}

/** End one early. */
export async function liftTimeoutAction(
    installedAppId: string,
    player: string
): Promise<{ error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), player: playerNameSchema })
        .safeParse({
            installedAppId,
            player
        });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.moderate",
            parsed.data.installedAppId
        );
        await liftTimeout(access.ownerId, parsed.data.installedAppId, parsed.data.player);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.timeout-lift",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.player }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotLiftTheTimeout")
        };
    }
}

const scheduleWindowSchema = z.object({
    days: z.array(z.number().int().min(0).max(6)).max(7),
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time looks like 23:00"),
    to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time looks like 06:00"),
    mode: z.enum(["on", "off", "sleep"])
});

const scheduleSchema = z.object({
    installedAppId: z.string().uuid(),
    schedule: z.object({
        enabled: z.boolean(),
        /** Checked against the platform's own zone list rather than a pattern: a
         *  name that looks right and does not exist would silently be read as UTC,
         *  and the schedule would fire at the wrong hour with nothing to show for
         *  it. */
        timezone: z
            .string()
            .min(1)
            .max(64)
            .refine(isKnownTimezone, "That is not a time zone this server knows"),
        otherwise: z.enum(["on", "off", "sleep"]),
        idleMinutes: z.number().int().min(MIN_IDLE_MINUTES).max(MAX_IDLE_MINUTES),
        windows: z.array(scheduleWindowSchema).max(24),
        // Bounded like the windows are, and for the same reason: this is written
        // into a settings blob that something later reads in a loop.
        routines: z
            .array(
                z.object({
                    id: z.string().min(1).max(64),
                    name: z.string().max(80),
                    enabled: z.boolean(),
                    days: z.array(z.number().int().min(0).max(6)).max(7),
                    at: z.string().regex(/^\d{2}:\d{2}$/, "A time like 04:00"),
                    actions: z
                        .array(
                            z.object({
                                kind: z.enum(["command", "broadcast", "restart", "backup"]),
                                value: z.string().max(400)
                            })
                        )
                        .min(1)
                        .max(8)
                })
            )
            .max(12)
    })
});

function isKnownTimezone(value: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

/** Declared rather than inferred: the schedule's own type is readonly all the
 *  way down, and the screen holds one of those. The schema still decides what is
 *  accepted; this only says what may be handed in. */
export interface GameScheduleInput {
    readonly installedAppId: string;
    readonly schedule: GameSchedule;
}

/** Save when a server should be up, and when it may go quiet. */
export async function saveGameScheduleAction(
    input: GameScheduleInput
): Promise<{ error?: string }> {
    const parsed = scheduleSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        // The schedule is written straight to the install's config, so nothing else
        // on the way would refuse a server this person may not touch.
        const { user } = await requireGameServer("games.manage", parsed.data.installedAppId);
        await setGameSchedule(parsed.data.installedAppId, parsed.data.schedule);
        await recordAudit({
            actorId: user.id,
            action: "games.schedule",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: {
                enabled: parsed.data.schedule.enabled,
                windows: parsed.data.schedule.windows.length
            }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheSchedule")
        };
    }
}

/**
 * Whether a player trying to join may start this server again.
 *
 * Only reaches a routed server: a stopped one has no port open, so the only thing
 * that can see the attempt is the router that already reads the name a player
 * dialed. Turning it off is for a server somebody wants to decide about
 * themselves - a machine that should not come up at four in the morning because
 * one person tried.
 */
export async function setWakeOnJoinAction(
    installedAppId: string,
    wake: boolean
): Promise<{ error?: string }> {
    if (!z.string().uuid().safeParse(installedAppId).success) {
        return { error: (await gameWords("minecraft"))("errors.thatServerDoesNotExist") };
    }
    try {
        await requireGameServer("games.manage", installedAppId);
        await patchInstallConfig(installedAppId, { [WAKE_KEY]: wake });
        revalidatePath(`/game-servers/${installedAppId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeThat")
        };
    }
}

/** Turn the whitelist on or off. Separate from the roster: it decides whether the
 *  list is enforced at all, which is the switch an operator actually reaches for. */
export async function setWhitelistEnforcedAction(
    installedAppId: string,
    enforced: boolean
): Promise<{ output?: string; error?: string }> {
    try {
        const { access } = await requireGameServer("games.moderate", installedAppId);
        const output = await runServerCommand(access.ownerId, installedAppId, [
            "whitelist",
            enforced ? "on" : "off"
        ]);
        return { output: output.trim() };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeTheWhitelist")
        };
    }
}

const accessSchema = z.object({
    installedAppId: z.string().uuid(),
    username: z.string().trim().min(1).max(16),
    /** One address, a range, or "any". Re-checked in the service against the same
     *  rule the form uses. */
    address: z.string().trim().min(1).max(43),
    note: z.string().trim().max(120).optional()
});

export type PlayerAccessInput = z.infer<typeof accessSchema>;

/**
 * Let a player in, from an address. This is the pair the server is closed by, so
 * it is the full manage grant rather than the moderator one: moderating decides
 * who is thrown out today, this decides who can ever get in.
 */
export async function grantPlayerAccessAction(
    input: PlayerAccessInput
): Promise<{ error?: string }> {
    const parsed = accessSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        // A reference from the screen is resolved here, against the addresses
        // this server already holds; a typed address passes through as typed.
        const address = await playerAccess.resolveAddressInput(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.address
        );
        // Answering a refusal clears it - but only when the address came from
        // the screen. A typed one that cleared a refusal would confirm a guess.
        const answersRefusal =
            address !== parsed.data.address || (await playerAccess.viewerSeesSignInAddresses());
        await playerAccess.grantPlayerAccess(access.ownerId, parsed.data.installedAppId, user.id, {
            username: parsed.data.username,
            address,
            answersRefusal,
            ...(parsed.data.note ? { note: parsed.data.note } : {})
        });
        await recordAudit({
            actorId: user.id,
            action: "minecraft.access-grant",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.username, address }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotAddThatPlayer")
        };
    }
}

/**
 * Who a Polaris name or address belongs to, and the Minecraft username they
 * linked.
 *
 * A server's player list is keyed by the username, and one wrong letter is
 * somebody who cannot join with nothing anywhere saying why - so the name is
 * taken from the account Mojang vouched for rather than retyped from a chat
 * message.
 *
 * Three answers, because the screen has three things to say: a name ready to add,
 * a person here who has linked nothing, and a name that is nobody.
 *
 * The addresses they are signed in from come back with it. The list needs one and
 * the operator filling it in is not on that person's line, so the choice is
 * between offering what the account already says and asking them over chat.
 */
export async function findMinecraftPlayerByUserAction(
    installedAppId: string,
    query: string
): Promise<{
    userId?: string;
    username?: string;
    /** True when that username was typed by its owner rather than proved. */
    unverified?: boolean;
    name?: string;
    addresses?: string[];
    /** The administrator keeps other accounts' addresses from this screen. */
    addressesHidden?: boolean;
    error?: string;
}> {
    const parsed = z.string().trim().min(1).max(120).safeParse(query);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.typeAPolarisUsernameOr") };
    try {
        const { user } = await requireGameServer("games.manage", installedAppId);
        const found = await findGameIdentity(parsed.data, "minecraft", user);
        if (!found) return { error: (await gameWords("minecraft"))("errors.nobodyHereGoesByThat") };
        // Only the ones a rule can be written against. A session that arrived
        // over something this build cannot parse is not an address to offer.
        // Where somebody else signs in from is theirs; an administrator decides
        // whether the people running a server are shown it.
        const shown = await playerAccess.viewerSeesSignInAddresses();
        const addresses = shown
            ? (await userSessionAddresses(found.userId)).filter(isAddressRule)
            : [];
        // Somebody who has not linked Minecraft can still be tied to a name the
        // operator types, so the account comes back either way.
        return {
            userId: found.userId,
            name: found.name,
            addresses,
            ...(shown ? {} : { addressesHidden: true }),
            ...(found.identity
                ? {
                      username: found.identity.label,
                      ...(found.identity.verified ? {} : { unverified: true })
                  }
                : {})
        };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotLookThatUp")
        };
    }
}

const linkSchema = z.object({
    installedAppId: z.string().uuid(),
    username: z.string().trim().min(1).max(16),
    userId: z.string().uuid(),
    /** False to tie the account to the player only as who they are, keeping the
     *  addresses typed for them. */
    followSignIns: z.boolean().default(true)
});

/**
 * Tie a player to a Polaris account, so they may connect only from where that
 * account is signed in to Polaris.
 */
export async function linkPlayerAccountAction(
    input: z.input<typeof linkSchema>
): Promise<{ told?: "chat" | "notification" | null; error?: string }> {
    const parsed = linkSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const { told } = await playerAccess.linkPlayerAccount(
            access.ownerId,
            parsed.data.installedAppId,
            user.id,
            {
                username: parsed.data.username,
                userId: parsed.data.userId,
                followSignIns: parsed.data.followSignIns
            }
        );
        await recordAudit({
            actorId: user.id,
            action: "minecraft.player-link",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: {
                player: parsed.data.username,
                userId: parsed.data.userId,
                followSignIns: parsed.data.followSignIns,
                told
            }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return { told };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotLinkThatPlayer")
        };
    }
}

const inviteSchema = z.object({
    installedAppId: z.string().uuid(),
    username: z.string().trim().min(1).max(16),
    email: z.string().trim().toLowerCase().email("Enter their email address").max(254),
    followSignIns: z.boolean().default(true)
});

/**
 * Invite a player who has no Polaris account yet, so the account they make is
 * tied to this name. Somebody who turns out to have one already is linked on
 * the spot instead - the operator asked for the same thing either way.
 */
export async function invitePlayerAccountAction(
    input: z.input<typeof inviteSchema>
): Promise<{
    linked?: true;
    told?: "chat" | "notification" | null;
    invite?: { url?: string; sendError?: string };
    error?: string;
}> {
    const parsed = inviteSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const result = await invitePlayer({
            installedAppId: parsed.data.installedAppId,
            email: parsed.data.email,
            player: parsed.data.username,
            followSignIns: parsed.data.followSignIns
        });
        if (result.error) return { error: result.error };
        if (result.userId) {
            const linked = await linkPlayerAccountAction({
                installedAppId: parsed.data.installedAppId,
                username: parsed.data.username,
                userId: result.userId,
                followSignIns: parsed.data.followSignIns
            });
            return linked.error ? { error: linked.error } : { linked: true, told: linked.told };
        }
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return { invite: result.invite ?? {} };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotInviteThem")
        };
    }
}

/** Untie a player from their Polaris account. */
export async function unlinkPlayerAccountAction(
    installedAppId: string,
    username: string
): Promise<{ error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), username: z.string().trim().min(1).max(16) })
        .safeParse({ installedAppId, username });
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatPlayerIsNotOn") };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        await playerAccess.unlinkPlayerAccount(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.username
        );
        await recordAudit({
            actorId: user.id,
            action: "minecraft.player-unlink",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.username }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotUnlinkThatPlayer")
        };
    }
}

/** The list as it stands, for a screen that is not polling the server itself. */
export async function playerAccessAction(
    installedAppId: string
): Promise<playerAccess.PlayerAccessView | null> {
    try {
        const { access } = await requireGameServer("games.read", installedAppId);
        return await playerAccess.forViewer(
            await playerAccess.listPlayerAccess(access.ownerId, installedAppId),
            undefined,
            installedAppId
        );
    } catch {
        return null;
    }
}

/**
 * The address Polaris sees this dashboard request arriving from.
 *
 * Offered as a fill for the address field, because the operator registering
 * themselves is almost always sitting on the line they will play from - and the
 * alternative is asking somebody to go and look their own IP up. It is only ever
 * a suggestion: the field stays editable, and what is typed is what is stored.
 */
export async function myAddressAction(): Promise<{ address: string | null }> {
    // Nothing about a particular server: it is the caller's own address, read for
    // the caller. Anybody who reaches a game server anywhere may ask.
    await requirePermissionAny("games.read");
    return { address: (await clientIp()) ?? null };
}

/** Take a player off the list, and off the server if they are on it. */
export async function revokePlayerAccessAction(
    installedAppId: string,
    username: string
): Promise<{ error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        await playerAccess.revokePlayerAccess(access.ownerId, installedAppId, username);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.access-revoke",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player: username }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotRemoveThatPlayer")
        };
    }
}

/** What dismissing refusals takes: the ones on the screen, each by who and when. */
const dismissRefusalSchema = z
    .array(
        z.object({ player: z.string().trim().min(1).max(64), at: z.string().datetime() }).strict()
    )
    .min(1)
    .max(50);

/** The owner done with refusals on the players screen - one, or every one they see. */
export async function dismissRefusalAction(
    installedAppId: string,
    which: unknown
): Promise<{ error?: string }> {
    try {
        const parsed = dismissRefusalSchema.safeParse(which);
        if (!parsed.success)
            return { error: (await gameWords("minecraft"))("errors.couldNotDismissThat") };
        const { access } = await requireGameServer("games.manage", installedAppId);
        await playerAccess.dismissRefusals(access.ownerId, installedAppId, parsed.data);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotDismissThat")
        };
    }
}

/** Take one address off a player, leaving whatever else they have. Removing the
 *  last one removes them, which the service decides so the two screens that call
 *  this cannot disagree about it. */
export async function revokePlayerAddressAction(
    installedAppId: string,
    username: string,
    address: string
): Promise<{ error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        const resolved = await playerAccess.resolveAddressInput(
            access.ownerId,
            installedAppId,
            address
        );
        await playerAccess.revokePlayerAddress(access.ownerId, installedAppId, username, resolved);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.access-revoke-address",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player: username, address: resolved }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotRemoveThatAddress")
        };
    }
}

/**
 * Stop checking where a player connects from, or start again.
 *
 * Off is a real loosening - a leaked account is then enough to get in - so it is
 * recorded like any other change to who can reach the server.
 */
export async function setAddressBindingAction(
    installedAppId: string,
    enabled: boolean
): Promise<{ error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        await playerAccess.setAddressBinding(access.ownerId, installedAppId, enabled);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.access-binding",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { enabled }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeThat")
        };
    }
}

/**
 * Move a server onto a different name.
 *
 * The records are written for the operator (an A record at this machine, and for
 * Java a SRV record so the port is not part of what a player types), which is why
 * this is the manage grant: it changes what the world can reach.
 */
export async function setGameHostnameAction(
    installedAppId: string,
    subdomain: string
): Promise<{ hostname?: string | null; error?: string }> {
    const parsed = z.string().trim().max(63).safeParse(subdomain);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatSubdomainIsTooLong") };
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        const install = access.install;
        // Which game it is decides both halves of the name: the label its servers
        // live under, and whether a client will look the port up for itself.
        const game = gameOfServer(install.catalogId);
        const hostname = await setGameHostname(access.ownerId, installedAppId, {
            name: install.name,
            ...(parsed.data ? { subdomain: parsed.data } : {}),
            srv: routesByHostname(install.catalogId),
            ...(game ? { gameLabel: game.domainLabel } : {})
        });
        await recordAudit({
            actorId: user.id,
            action: "minecraft.hostname",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { hostname }
        });
        revalidatePath(`/game-servers/${installedAppId}`);
        return { hostname };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSetThatAddress")
        };
    }
}

/**
 * Put a Java server behind the shared port, or take it back off.
 *
 * The manage grant for the same reason as the name itself: it decides what a player
 * types and what the world can reach. The refusals - a game that carries no hostname
 * to route on, a player list bound to addresses - live with the change rather than
 * here, so the same rules apply however this is called.
 */
export async function setGameRoutedAction(
    installedAppId: string,
    routed: boolean
): Promise<{ ok?: true; error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        await setGameRouted(access.ownerId, installedAppId, routed);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.routed",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { routed }
        });
        revalidatePath(`/game-servers/${installedAppId}`);
        return { ok: true };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeThat")
        };
    }
}

/**
 * Rename a server.
 *
 * Only what Polaris calls it. The address is deliberately left alone: it was
 * derived from the name when the server was created, players have it written down,
 * and silently moving a server because somebody fixed a typo would be worse than
 * the two names disagreeing. Changing the address is its own control, next to this.
 */
export async function renameGameServerAction(
    installedAppId: string,
    name: string
): Promise<{ name?: string; error?: string }> {
    const parsed = z
        .string()
        .trim()
        .min(1, (await gameWords("games"))("errors.giveTheServerAName"))
        .max(60)
        .safeParse(name);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatNameWillNotDo")
        };
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        const install = access.install;
        await prisma.installedApp.update({
            where: { id: install.id },
            data: { name: parsed.data }
        });
        await recordAudit({
            actorId: user.id,
            action: "games.rename",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { from: install.name, to: parsed.data }
        });
        revalidatePath(`/game-servers/${installedAppId}`);
        revalidatePath("/game-servers");
        return { name: parsed.data };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotRenameTheServer")
        };
    }
}

/** Where the image looks for the picture shown beside the server in the client's
 *  multiplayer list. */
const ICON_PATH = "/data/server-icon.png";

/** Minecraft's own rule: exactly this, in pixels, or it is ignored. */
const ICON_SIDE = 64;

/** A 64x64 PNG is a couple of kilobytes. This is loose enough never to reject a
 *  real one and tight enough that nothing large is pushed into a container. */
const MAX_ICON_BYTES = 512 * 1024;

const iconSchema = z.object({
    installedAppId: z.string().uuid(),
    /** The PNG, base64 encoded, already scaled to 64x64 by the browser. */
    png: z
        .string()
        .min(1)
        .max(Math.ceil((MAX_ICON_BYTES * 4) / 3) + 64)
});

/**
 * The picture beside the server in the multiplayer list.
 *
 * The browser scales whatever was picked to 64x64 before sending it, because that
 * is the only size Minecraft accepts and asking somebody to go and resize a file
 * themselves is not a feature. That makes the client the convenient path and not
 * the authority: the bytes are checked here for being a PNG of exactly that size,
 * since anything else is silently ignored by the server and would look like Polaris
 * had lost the upload.
 */
export async function setServerIconAction(input: {
    installedAppId: string;
    png: string;
}): Promise<{ error?: string }> {
    const parsed = iconSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatImageWillNotDo")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const bytes = Buffer.from(parsed.data.png, "base64");
        if (bytes.length === 0)
            throw new Error((await gameWords("games"))("errors.thatImageIsEmpty"));
        if (bytes.length > MAX_ICON_BYTES)
            throw new Error((await gameWords("games"))("errors.thatImageIsTooLarge"));
        const size = pngSize(bytes);
        if (!size) throw new Error((await gameWords("games"))("errors.thatIsNotAPng"));
        if (size.width !== ICON_SIDE || size.height !== ICON_SIDE) {
            throw new Error(
                (await gameWords("games"))("errors.iconSize", { size: `${ICON_SIDE}x${ICON_SIDE}` })
            );
        }

        if (!access.install.applicationId)
            throw new Error((await gameWords("minecraft"))("errors.thisServerHasNotBeen"));
        await writeContainerFile(access.install.applicationId, access.ownerId, ICON_PATH, bytes);
        // What the panel shows without reaching into the container for it.
        await patchInstallConfig(parsed.data.installedAppId, {
            iconSetAt: new Date().toISOString()
        });
        await recordAudit({
            actorId: user.id,
            action: "games.icon",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSetTheIcon")
        };
    }
}

/**
 * A PNG's dimensions, from its header.
 *
 * The signature and then IHDR, which the format requires to be the first chunk, so
 * the width and height sit at a fixed offset. Enough to refuse the wrong size
 * without a decoder, and the only thing that has to be known about the file.
 */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length < 24 || !signature.every((byte, index) => bytes[index] === byte)) return null;
    if (bytes.toString("ascii", 12, 16) !== "IHDR") return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Hand the firewall's blocked addresses to the server's own ban list. */
export async function applyFirewallBansAction(
    installedAppId: string
): Promise<{ banned?: number; error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const banned = await applyFirewallBans(access.ownerId, installedAppId);
        if (banned > 0) {
            await recordAudit({
                actorId: user.id,
                action: "minecraft.firewall-apply",
                targetType: "installedApp",
                targetId: installedAppId,
                metadata: { banned }
            });
        }
        return { banned };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotApplyTheFirewall")
        };
    }
}

/** Flush the world to disk, for before a backup or a restart. */
export async function saveWorldAction(
    installedAppId: string
): Promise<{ output?: string; error?: string }> {
    try {
        const { access } = await requireGameServer("games.moderate", installedAppId);
        const output = await runServerCommand(access.ownerId, installedAppId, ["save-all"]);
        return { output: output.trim() };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheWorld")
        };
    }
}

/**
 * The map, and the copies of it.
 *
 * All of these are the manage grant rather than the moderator one, backing up
 * included: every one of them writes into the world volume, and a restore or a
 * new world decides which map the server comes back on. Each is recorded for the
 * same reason - replacing the map is the least reversible thing this panel can
 * do to a server people have built on.
 */

const worldNameSchema = z.object({
    installedAppId: z.string().uuid(),
    /** A level as it is named on disk. Re-checked in the service against the same
     *  rule, since this decides a path inside the container. */
    level: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .refine(isLevelName, schemaWords("minecraft", "errors.thatIsNotAWorld"))
});

const backupNameSchema = z.object({
    installedAppId: z.string().uuid(),
    name: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .refine(isBackupName, schemaWords("minecraft", "errors.thatIsNotABackup"))
});

const newWorldSchema = z.object({
    installedAppId: z.string().uuid(),
    /** Blank generates a random world. */
    seed: z.string().trim().max(64).optional(),
    /** The shape of the world. Java only; Bedrock names its own differently. */
    levelType: z.string().trim().max(64).refine(isLevelType, "That is not a world type").optional(),
    /** Which biome the whole overworld is, when the type is the one-biome one. */
    biome: z.string().trim().max(64).refine(isBiome, "That is not a biome").optional(),
    /** Java only: carry every player's bag, stats and advancements across. */
    keepPlayers: z.boolean().default(false)
});

export type NewWorldInput = z.infer<typeof newWorldSchema>;

/** Copy the world into an archive on the server. */
export async function backUpWorldAction(
    installedAppId: string
): Promise<{ name?: string; error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        const backup = await createWorldBackup(access.ownerId, installedAppId);
        await recordAudit({
            actorId: user.id,
            action: "games.world-backup",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { name: backup.name, bytes: backup.sizeBytes }
        });
        return { name: backup.name };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotBackUpThe")
        };
    }
}

/**
 * What optimizing this world would do, measured rather than estimated.
 *
 * The same run as the real one with nothing written, so the number on screen is
 * the number that will happen. Needs the server stopped, like the real one: what
 * a running server has on disk at any moment is not what it will have a second
 * later.
 */
export async function previewWorldTrimAction(
    installedAppId: string
): Promise<{
    summary?: string;
    removed?: number;
    freedBytes?: number;
    /** The script would not go ahead on this world; `summary` says why. */
    refused?: boolean;
    error?: string;
}> {
    const { access } = await requireGameServer("games.manage", installedAppId);
    const { previewWorldTrim } = await import("../../lib/minecraft/world-trim-service");
    const { describeTrim } = await import("../../lib/minecraft/world-trim");
    const outcome = await previewWorldTrim(access.ownerId, installedAppId);
    if (!outcome.report)
        return {
            error:
                outcome.failure ?? (await gameWords("minecraft"))("errors.couldNotMeasureTheWorld")
        };
    return {
        summary: describeTrim(outcome.report),
        removed: outcome.report.removed,
        freedBytes: outcome.report.freedBytes,
        refused: outcome.report.refused !== null
    };
}

/**
 * Do it, stopping the server for it and putting it back as it was. Always backed
 * up first - the backup's name comes back so the screen can offer to restore it.
 */
export async function optimizeWorldAction(
    installedAppId: string
): Promise<{ summary?: string; backup?: string | null; refused?: boolean; error?: string }> {
    const { user, access } = await requireGameServer("games.manage", installedAppId);
    const { optimizeWorldNow } = await import("../../lib/minecraft/world-trim-service");
    const { describeTrim } = await import("../../lib/minecraft/world-trim");
    const outcome = await optimizeWorldNow(access.ownerId, installedAppId);
    if (!outcome.report)
        return {
            error:
                outcome.failure ?? (await gameWords("minecraft"))("errors.couldNotOptimizeTheWorld")
        };
    await recordAudit({
        actorId: user.id,
        action: "games.world-optimize",
        targetType: "installedApp",
        targetId: installedAppId,
        metadata: {
            removed: outcome.report.removed,
            freedBytes: outcome.report.freedBytes,
            backup: outcome.report.backup?.name ?? null,
            refused: outcome.report.refused?.reason ?? null
        }
    });
    return {
        summary: describeTrim(outcome.report),
        backup: outcome.report.backup?.name ?? null,
        refused: outcome.report.refused !== null
    };
}

/** The operator checked the world after a past optimization and it is fine. */
export async function acknowledgeWorldTrimAction(installedAppId: string): Promise<{ error?: string }> {
    const { access } = await requireGameServer("games.manage", installedAppId);
    const { WORLD_TRIM_RUN_KEY } = await import("../../lib/minecraft/world-trim");
    const install = await prisma.installedApp.findFirst({
        where: { id: installedAppId, ownerId: access.ownerId },
        select: { config: true }
    });
    const stored = readInstallConfig(install?.config)[WORLD_TRIM_RUN_KEY];
    if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return {};
    await patchInstallConfig(installedAppId, {
        [WORLD_TRIM_RUN_KEY]: { ...(stored as Record<string, unknown>), acknowledged: true }
    });
    return {};
}

const worldTrimSchema = z.object({
    installedAppId: z.string().uuid(),
    enabled: z.boolean(),
    /** Ticks of inhabited time a chunk needs to be kept. */
    keepTicks: z
        .number()
        .int()
        .min(0)
        .max(24_000 * 30),
    keepRadius: z.number().int().min(0).max(64),
    everyDays: z.number().int().min(1).max(365)
});

export type WorldTrimInput = z.infer<typeof worldTrimSchema>;

/** Whether Polaris may do this on its own, and how. */
export async function saveWorldTrimAction(input: WorldTrimInput): Promise<{ error?: string }> {
    const parsed = worldTrimSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, ...settings } = parsed.data;
    await requireGameServer("games.manage", installedAppId);
    const { WORLD_TRIM_KEY } = await import("../../lib/minecraft/world-trim");
    await patchInstallConfig(installedAppId, { [WORLD_TRIM_KEY]: settings });
    return {};
}

/** Modpacks on Modrinth, for a server that wants to become one. */
export async function searchModpacksAction(
    installedAppId: string,
    query: string,
    version?: string
): Promise<{ packs?: ModrinthProject[]; error?: string }> {
    await requireGameServer("games.read", installedAppId);
    const { searchModpacks } = await import("../../lib/minecraft/modrinth");
    return { packs: await searchModpacks(query, version ?? null).catch(() => []) };
}

const modpackSchema = z.object({
    installedAppId: z.string().uuid(),
    /** The pack, or blank to stop running one. */
    modpack: z.string().trim().max(200),
    restart: z.boolean().default(false)
});

/**
 * Put a modpack on this server, or take the one it runs off.
 *
 * Not an addition to what the server has: a modpack decides the loader, the
 * release and every mod, and the image installs it over whatever was there. So
 * the project list is cleared with the same save rather than left behind, where
 * it would be a handful of mods the pack never asked for competing with the ones
 * it brought.
 *
 * The world is not touched. It may still be a world the pack cannot read - a
 * modded world is the mods that made it - which is what the screen says before
 * this is called.
 */
export async function setModpackAction(
    input: z.infer<typeof modpackSchema>
): Promise<{ error?: string }> {
    const parsed = modpackSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkThePackAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const install = await prisma.installedApp.findFirst({
            where: { id: parsed.data.installedAppId, ownerId: access.ownerId },
            select: { applicationId: true }
        });
        if (!install?.applicationId)
            throw new Error((await gameWords("minecraft"))("errors.thisServerHasNotBeen"));

        const pack = parsed.data.modpack.trim();
        if (pack.length > 0 && !isModpackReference(pack))
            throw new Error((await gameWords("games"))("errors.thatIsAModpackShort"));

        const vars =
            pack.length > 0
                ? [
                      { key: SOFTWARE_KEY, value: "MODRINTH", isSecret: false },
                      { key: "MODRINTH_MODPACK", value: pack, isSecret: false },
                      // The pack brings its own, and what was here was chosen for a
                      // different server.
                      { key: PROJECTS_KEY, value: "", isSecret: false }
                  ]
                : [
                      { key: SOFTWARE_KEY, value: "PAPER", isSecret: false },
                      { key: "MODRINTH_MODPACK", value: "", isSecret: false }
                  ];
        await setEnvVars("application", install.applicationId, access.ownerId, vars);
        await recordAudit({
            actorId: user.id,
            action: "games.modpack",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { modpack: pack }
        });
        if (parsed.data.restart)
            await deployApplication(install.applicationId, access.ownerId, user.id);
        else await markModsChanged(parsed.data.installedAppId).catch(() => undefined);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeTheModpack")
        };
    }
}

/**
 * Search SpigotMC for a plugin.
 *
 * On the server rather than in the browser, like the Modrinth browser and for the
 * same two reasons: the dashboard should not make somebody's machine talk to a
 * third party to render a page, and what comes back is other people's text, which
 * is validated into a known shape before anything renders it.
 */
export async function searchSpigotAction(
    installedAppId: string,
    query: string
): Promise<{ plugins?: SpigotPlugin[]; error?: string }> {
    await requireGameServer("games.read", installedAppId);
    const { searchSpigot } = await import("../../lib/minecraft/spiget");
    return { plugins: await searchSpigot(query).catch(() => []) };
}

/** The plugins already on a server's list, as what they are rather than as
 *  numbers - a list of five-digit ids is not something anybody can read. */
export async function readSpigotPluginsAction(
    installedAppId: string,
    ids: readonly number[]
): Promise<{ plugins?: SpigotPlugin[]; error?: string }> {
    await requireGameServer("games.read", installedAppId);
    const { readSpigotPlugins } = await import("../../lib/minecraft/spiget");
    return { plugins: await readSpigotPlugins(ids).catch(() => []) };
}

const spigotListSchema = z.object({
    installedAppId: z.string().uuid(),
    ids: z.array(z.number().int().positive().max(9_999_999)).max(100)
});

/** Write the list. Takes effect on the next restart, which is when the image
 *  fetches what is on it. */
export async function saveSpigotPluginsAction(
    input: z.infer<typeof spigotListSchema>
): Promise<{ error?: string }> {
    const parsed = spigotListSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheListAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const install = await prisma.installedApp.findFirst({
            where: { id: parsed.data.installedAppId, ownerId: access.ownerId },
            select: { applicationId: true }
        });
        if (!install?.applicationId)
            throw new Error((await gameWords("minecraft"))("errors.thisServerHasNotBeen"));
        const { formatSpigetList, SPIGET_KEY } = await import("../../lib/minecraft/spiget");
        await setEnvVars("application", install.applicationId, access.ownerId, [
            { key: SPIGET_KEY, value: formatSpigetList(parsed.data.ids), isSecret: false }
        ]);
        await markModsChanged(parsed.data.installedAppId).catch(() => undefined);
        await recordAudit({
            actorId: user.id,
            action: "games.plugins.spigot",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { count: parsed.data.ids.length }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheList")
        };
    }
}

const backupPolicySchema = z.object({
    installedAppId: z.string().uuid(),
    every: z.enum(["off", "hourly", "six-hourly", "daily", "weekly"]),
    /** 0 means no count limit. */
    keepLast: z.number().int().min(0).max(MAX_KEEP_LAST),
    /** 0 means no size limit. */
    maxBytes: z.number().int().min(0).max(MAX_BACKUP_BYTES),
    notifyOnFailure: z.boolean(),
    onShutdown: z.boolean()
});

export type BackupPolicyInput = z.infer<typeof backupPolicySchema>;

/** How often this server's world is copied, and how much of it is kept. */
export async function saveBackupPolicyAction(
    input: BackupPolicyInput
): Promise<{ error?: string }> {
    const parsed = backupPolicySchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, ...rules } = parsed.data;
    try {
        // The policy is written straight to the install's config, so nothing else
        // on the way would refuse a server this person may not touch.
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        await setBackupPolicy(installedAppId, rules);
        // Write it through to the backup engine as well. The sweep that actually
        // takes these copies reads plans now, so a schedule saved only into this
        // app's config would be a control that looks like it works and does
        // nothing. Both screens end up describing the same plan.
        await applyWorldSchedule(
            access.install.ownerId,
            installedAppId,
            access.install.name,
            rules
        ).catch(() => undefined);
        await recordAudit({
            actorId: user.id,
            action: "games.backup-policy",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { every: rules.every, keepLast: rules.keepLast, maxBytes: rules.maxBytes }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheBackup")
        };
    }
}

/** Take an archive off the server. */
export async function deleteWorldBackupAction(
    installedAppId: string,
    name: string
): Promise<{ error?: string }> {
    const parsed = backupNameSchema.safeParse({ installedAppId, name });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatIsNotABackup")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        await deleteWorldBackup(access.ownerId, parsed.data.installedAppId, parsed.data.name);
        await recordAudit({
            actorId: user.id,
            action: "games.world-backup-delete",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { name: parsed.data.name }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotDeleteTheBackup")
        };
    }
}

/** Put an archived world back and restart onto it. The map it was on stays. */
export async function restoreWorldBackupAction(
    installedAppId: string,
    name: string
): Promise<{ level?: string; error?: string }> {
    const parsed = backupNameSchema.safeParse({ installedAppId, name });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatIsNotABackup")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const restored = await restoreWorldBackup(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.name,
            user.id
        );
        await recordAudit({
            actorId: user.id,
            action: "games.world-restore",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { name: parsed.data.name, level: restored.level }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return { level: restored.level };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotRestoreThatBackup")
        };
    }
}

/**
 * Put the settings on disk out of the way and start the server again.
 *
 * The way out of the one crash Polaris can name. Settings written by a newer
 * Minecraft than the server now runs cannot be read by it, and it dies while
 * loading them - so there is nothing to fix in the game, only a folder to move,
 * and the server writes its own again on the next boot. Offered on the banner
 * that names the crash rather than buried under settings, because the person
 * reading that banner is the person who needs it.
 *
 * Nothing is deleted. What moves lands in a folder beside the world, so an
 * operator who had tuned something has it.
 */
export async function resetServerConfigAction(
    installedAppId: string
): Promise<{ moved?: boolean; error?: string }> {
    try {
        const { user, access } = await requireGameServer("games.manage", installedAppId);
        if (!access.install.applicationId)
            throw new Error((await gameWords("minecraft"))("errors.thisServerHasNotBeen"));
        const aside = await setAsideVersionedConfig(access.ownerId, installedAppId);
        // Cleared before the start, or the server comes up under a banner saying
        // it is stopped for a crash it is currently being given a chance to avoid.
        // If it crashes anyway the health sweep writes it back within the minute.
        await clearCrashLoop(installedAppId);
        await setApplicationRunning(access.install.applicationId, access.ownerId, true, user.id);
        await recordAudit({
            actorId: user.id,
            action: "games.config-reset",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { movedTo: aside }
        });
        revalidatePath(`/game-servers/${installedAppId}`);
        return { moved: aside !== null };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotResetTheServer")
        };
    }
}

/**
 * Hold the loader at the version on disk, and start the server.
 *
 * The fix for a server that could not download its own loader: what it already
 * installed runs, and nothing is asked of the repository that failed. Offered on
 * the banner that names that crash. A server with no installed version to hold
 * is refused rather than started into the same loop.
 */
export async function pinLoaderAndStartAction(
    installedAppId: string
): Promise<{ loader?: string; version?: string; error?: string }> {
    const words = await gameWords("minecraft");
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return { error: words("errors.thatServerDoesNotExist") };
    try {
        const { user, access } = await requireGameServer("games.manage", parsed.data);
        if (!access.install.applicationId) throw new Error(words("errors.thisServerHasNotBeen"));
        const pinned = await pinInstalledLoader(access.ownerId, parsed.data);
        if (pinned.state === "unavailable") return { error: words("errors.noInstalledLoader") };
        if (pinned.state === "held" && !pinned.installed) {
            return {
                error: words("errors.heldLoaderNotInstalled", {
                    loader: pinned.loader,
                    version: pinned.version
                })
            };
        }
        // Cleared before the start, for the same reason the settings reset does.
        await clearCrashLoop(parsed.data);
        await setApplicationRunning(access.install.applicationId, access.ownerId, true, user.id);
        await recordAudit({
            actorId: user.id,
            action: "games.loader-pinned",
            targetType: "installedApp",
            targetId: parsed.data,
            metadata: { loader: pinned.loader, version: pinned.version }
        });
        revalidatePath(`/game-servers/${parsed.data}`);
        return { loader: pinned.loader, version: pinned.version };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : words("errors.couldNotPinTheLoader")
        };
    }
}

/** Where this server's mod loader stands, for the card under Settings. */
export async function readLoaderPinAction(
    installedAppId: string
): Promise<{ view?: LoaderPinView; error?: string }> {
    const words = await gameWords("minecraft");
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return { error: words("errors.thatServerDoesNotExist") };
    try {
        const { access } = await requireGameServer("games.read", parsed.data);
        const view = await readLoaderPin(access.ownerId, parsed.data);
        return view ? { view } : { error: words("errors.thisServerHasNotBeen") };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : words("errors.couldNotReadTheLoader")
        };
    }
}

/**
 * The loader a modpack server's pack runs on, for the Mods tab. Null when the
 * pack does not say or the server cannot be read; the tab browses every loader
 * then, so this never fails the screen.
 */
export async function readPackLoaderAction(installedAppId: string): Promise<string | null> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return null;
    try {
        const { access } = await requireGameServer("games.read", parsed.data);
        return await readPackLoader(access.ownerId, parsed.data);
    } catch {
        return null;
    }
}

/**
 * Let the held loader go once, so the next start installs the newest one - and
 * restart now when the server is up. Pinned again by the health sweep once the
 * new version is installed and the server is up.
 */
export async function updateLoaderAction(
    installedAppId: string
): Promise<{ restarted?: boolean; error?: string }> {
    const words = await gameWords("minecraft");
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return { error: words("errors.thatServerDoesNotExist") };
    try {
        const { user, access } = await requireGameServer("games.manage", parsed.data);
        const applicationId = access.install.applicationId;
        if (!applicationId) throw new Error(words("errors.thisServerHasNotBeen"));
        const released = await releaseLoaderOnce(access.ownerId, parsed.data);
        if (!released) return { error: words("errors.loaderNotHeld") };
        const app = await prisma.application.findFirst({
            where: { id: applicationId },
            select: { desiredState: true }
        });
        const restart = app?.desiredState === "running";
        if (restart) await deployApplication(applicationId, access.ownerId, user.id);
        await recordAudit({
            actorId: user.id,
            action: "games.loader-update",
            targetType: "installedApp",
            targetId: parsed.data,
            metadata: { from: released.from, restarted: restart }
        });
        revalidatePath(`/game-servers/${parsed.data}`);
        return { restarted: restart };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : words("errors.couldNotUpdateTheLoader")
        };
    }
}

/** The loader versions this server can be moved to, newest first. */
export async function loaderVersionsAction(
    installedAppId: string
): Promise<{ versions?: LoaderVersions | null; error?: string }> {
    const words = await gameWords("minecraft");
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success) return { error: words("errors.thatServerDoesNotExist") };
    try {
        const { access } = await requireGameServer("games.read", parsed.data);
        return { versions: await loaderVersionsFor(access.ownerId, parsed.data) };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : words("errors.couldNotReadTheLoader")
        };
    }
}

const loaderChoiceSchema = z.object({
    installedAppId: z.string().uuid(),
    version: z.string().trim().regex(VERSION_SHAPE)
});

/**
 * Hold the server at a loader version somebody picked from the repository's
 * list, and restart now when the server is up.
 */
export async function chooseLoaderVersionAction(input: {
    installedAppId: string;
    version: string;
}): Promise<{ restarted?: boolean; error?: string }> {
    const words = await gameWords("minecraft");
    const parsed = loaderChoiceSchema.safeParse(input);
    if (!parsed.success) return { error: words("errors.loaderVersionUnknown") };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const applicationId = access.install.applicationId;
        if (!applicationId) throw new Error(words("errors.thisServerHasNotBeen"));
        const chosen = await chooseLoaderVersion(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.version
        );
        if (chosen.state === "refused") {
            return {
                error:
                    chosen.reason === "unknown"
                        ? words("errors.loaderVersionUnknown")
                        : words("errors.noLoaderToChoose")
            };
        }
        const app = await prisma.application.findFirst({
            where: { id: applicationId },
            select: { desiredState: true }
        });
        const restart = app?.desiredState === "running";
        if (restart) await deployApplication(applicationId, access.ownerId, user.id);
        await recordAudit({
            actorId: user.id,
            action: "games.loader-choose",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { from: chosen.from, to: parsed.data.version, restarted: restart }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return { restarted: restart };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : words("errors.couldNotUpdateTheLoader")
        };
    }
}

/** Generate a new map, optionally carrying what every player is holding. */
export async function newWorldAction(
    input: NewWorldInput
): Promise<{ level?: string; carried?: boolean; error?: string }> {
    const parsed = newWorldSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const created = await newWorld(
            access.ownerId,
            parsed.data.installedAppId,
            {
                ...(parsed.data.seed ? { seed: parsed.data.seed } : {}),
                ...(parsed.data.levelType ? { levelType: parsed.data.levelType } : {}),
                ...(parsed.data.biome ? { biome: parsed.data.biome } : {}),
                keepPlayers: parsed.data.keepPlayers
            },
            user.id
        );
        await recordAudit({
            actorId: user.id,
            action: "games.world-new",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: {
                level: created.level,
                seeded: Boolean(parsed.data.seed),
                keptPlayers: created.carried
            }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return { level: created.level, carried: created.carried };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotStartANew")
        };
    }
}

/**
 * Rebuild this server as a blueprint, on a fresh map.
 *
 * The heaviest thing on the Settings screen and the one that most looks like a
 * delete, so it is recorded with what it was turned into. It is not a delete: the
 * address, the player list, the grants other people hold on it and the map it was
 * on are all still there afterwards - see games-reset for why each of those is
 * deliberately untouched.
 */
export async function resetGameServerAction(
    input: ResetMinecraftServerInput
): Promise<{ level?: string; version?: string; carried?: boolean; error?: string }> {
    const parsed = resetMinecraftServerSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const { installedAppId, ...shape } = parsed.data;
        const done = await resetMinecraftServer(access.ownerId, installedAppId, user.id, shape);
        await recordAudit({
            actorId: user.id,
            action: "games.reset",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: {
                blueprint: shape.blueprintId,
                map: shape.mapId ?? null,
                version: done.version,
                level: done.level,
                keptPlayers: done.carried,
                configReset: done.configReset,
                // Where the worlds this server can no longer open went. In the
                // record because it is the answer to "where is my world" asked
                // a week later, when nobody remembers the reset.
                worldsAside: done.worldsAside
            }
        });
        revalidatePath(`/game-servers/${installedAppId}`);
        return { level: done.level, version: done.version, carried: done.carried };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotResetTheServer2")
        };
    }
}

/** Boot the server onto a map it already has. */
export async function switchWorldAction(
    installedAppId: string,
    level: string
): Promise<{ error?: string }> {
    const parsed = worldNameSchema.safeParse({ installedAppId, level });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatIsNotAWorld")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        await switchLevel(access.ownerId, parsed.data.installedAppId, parsed.data.level, user.id);
        await recordAudit({
            actorId: user.id,
            action: "games.world-switch",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { level: parsed.data.level }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSwitchWorld")
        };
    }
}

/** Delete a map the server is not on. */
export async function deleteWorldAction(
    installedAppId: string,
    level: string
): Promise<{ error?: string }> {
    const parsed = worldNameSchema.safeParse({ installedAppId, level });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatIsNotAWorld")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        await deleteLevel(access.ownerId, parsed.data.installedAppId, parsed.data.level);
        await recordAudit({
            actorId: user.id,
            action: "games.world-delete",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { level: parsed.data.level }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotDeleteThatWorld")
        };
    }
}

/** A line typed in the console, sent as the console would send it. */
export async function sendConsoleCommandAction(
    installedAppId: string,
    line: string
): Promise<{ output?: string; error?: string; refused?: boolean }> {
    const parsed = consoleSchema.safeParse({ installedAppId, line });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.thatCommandIsNotValid")
        };
    try {
        // The console runs any command the server takes, op included, so it is not
        // the moderator grant - but it is no longer the full one either. Somebody
        // who should run commands and not rebuild the server has a grant of their
        // own now, and everybody who could manage still holds it.
        const { user, access } = await requireGameServer(
            "games.console",
            parsed.data.installedAppId
        );
        const output = await runConsoleCommand(user, access, parsed.data.line);
        // The game answers a line it would not run with text, not an error.
        return isRefusedReply(editionFor(access), output) ? { output, refused: true } : { output };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.theServerDidNotAccept2")
        };
    }
}

/**
 * Save the server's settings and restart it onto them. The image writes
 * server.properties from its environment at boot, so a setting is not a live
 * value to poke at - it is the container's environment, and applying it is a
 * redeploy. Which is why this says so on the button rather than pretending the
 * change is instant.
 */
const projectFitSchema = z.object({
    installedAppId: z.string().uuid(),
    /** A Modrinth slug, which is what the URL of a project is made of. */
    slug: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z0-9_-]+$/, "That is not a project")
});

/**
 * Whether this server could actually load that project.
 *
 * Asked before a restart rather than discovered after one. A project with no
 * build for this server's software and release does not fail when it is added to
 * the list - it fails minutes later, on a server that is already down, in a log
 * nobody has open, and the operator is left with a restart that appears to have
 * eaten their server.
 *
 * Nothing is refused on an answer nobody has. Modrinth being unreachable, a
 * server pinned to no particular release, and software that loads nothing at all
 * are all "not known to be wrong", which is what `knownUnsupported` means by
 * positively: refusing a change because an index was down would be the worse
 * failure of the two.
 */
export async function projectFitsAction(input: {
    installedAppId: string;
    slug: string;
}): Promise<{ fits: boolean; version?: string; error?: string }> {
    const parsed = projectFitSchema.safeParse(input);
    if (!parsed.success) {
        return {
            fits: false,
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    }
    try {
        const { access } = await requireGameServer("games.manage", parsed.data.installedAppId);
        if (!access.install.applicationId) return { fits: true };
        const env = await listEnvVars("application", access.install.applicationId, access.ownerId);
        const software = env.find((entry) => entry.key === SOFTWARE_KEY)?.value ?? "";
        const loader = loaderForType(software);
        const version = env.find((entry) => entry.key === "VERSION")?.value ?? "";
        // A password project lists builds for releases it stops at boot on, so
        // its own floor is asked first rather than left to Modrinth.
        if (
            joinGuardFor(software)?.slug === parsed.data.slug.toLowerCase() &&
            joinGuardFits(software, version) === null
        ) {
            return { fits: false, version };
        }
        if (!loader || wantsLatest(version)) return { fits: true };
        return {
            fits: !knownUnsupported(await commonVersions([parsed.data.slug], loader), version),
            version
        };
    } catch {
        return { fits: true };
    }
}

/**
 * Save settings, and optionally restart so they take effect now.
 *
 * The image writes server.properties from its environment at boot, so nothing
 * here reaches a running server: a value saved without a restart is a value the
 * server picks up the next time it starts, whenever that is. That is worth having
 * on its own - somebody writing a description at four in the afternoon should not
 * have to choose between losing it and disconnecting everybody who is playing.
 */
/**
 * The mods the players install, which the server never does.
 *
 * Kept on the install rather than in the container's own list: a mod with no
 * server side on that list is a mod the server tries to load and cannot. Nothing
 * restarts for this - it changes what the pack link hands a player, and they run
 * their command again.
 */
export async function updateClientModsAction(
    installedAppId: string,
    entries: string[]
): Promise<{ error?: string }> {
    const parsed = clientModsSchema.safeParse({ installedAppId, entries });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheList")
        };
    try {
        const { user } = await requireGameServer("games.manage", parsed.data.installedAppId);
        await patchInstallConfig(parsed.data.installedAppId, {
            [CLIENT_MODS_KEY]: formatProjectList(parsed.data.entries)
                .split(",")
                .filter((entry) => entry.length > 0)
        });
        await recordAudit({
            actorId: user.id,
            action: "game.client-mods",
            targetType: "installed-app",
            targetId: parsed.data.installedAppId,
            metadata: { count: parsed.data.entries.length }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return {};
    } catch (error) {
        return {
            error:
                error instanceof Error
                    ? await messageText(error.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheList")
        };
    }
}

const clientModsSchema = z.object({
    installedAppId: z.string().uuid(),
    entries: z.array(z.string().trim().min(1).max(120)).max(100)
});

export async function updateServerSettingsAction(
    installedAppId: string,
    values: Array<{ key: string; value: string }>,
    /** False stores the values and leaves the running server alone. */
    restart = true
): Promise<{
    error?: string;
    /** What the heap was moved to, when saving this changed what the server has
     *  to hold. Absent on every ordinary save. */
    memory?: MemoryChange;
    /** True when a figure typed here took the heap back from the plan. */
    memoryFixed?: boolean;
}> {
    const parsed = settingsSchema.safeParse({ installedAppId, values });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheSettingsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const install = access.install;
        if (!install.applicationId)
            throw new Error((await gameWords("minecraft"))("errors.thisServerHasNotBeen"));
        const manifest = findApp(install.catalogId);
        if (!manifest) throw new Error((await gameWords("games"))("errors.unknownApp"));

        // Only what the manifest declares as tunable, only values it allows: the
        // form is a view of this list, not the authority on it.
        const tunables = tunableEnvVars(manifest);
        const vars = parsed.data.values.flatMap((entry) => {
            const field = tunables.find((item) => item.key === entry.key);
            if (!field) return [];
            const value = normalizeEnvValue(field, entry.value);
            // A declared field whose value does not fit is said out loud rather
            // than dropped. Dropping it is how a setting looks saved, is not, and
            // the server it feeds restarts forever on the old value.
            if (!isAllowedEnvValue(field, value))
                throw new Error(`${field.label}: ${envFormatHint(field)}`);
            return [{ key: entry.key, value, isSecret: Boolean(field.secret) }];
        });
        if (vars.length === 0) throw new Error((await gameWords("games"))("errors.nothingToSave"));

        // Changing the software or the release changes what the server can load,
        // and the password guard is the one thing on it that was closing it. A
        // plugin does not load on a mod loader, and Polaris's login mod only on
        // the release it was built for, so a server moved across would have come
        // up with nobody asked for a password and nothing saying so - or, for the
        // mod, not come up at all.
        const applicationId = install.applicationId;
        const storedMemory = vars.some((entry) => entry.key === MEMORY_KEY)
            ? ((await listEnvVars("application", applicationId, access.ownerId)).find(
                  (entry) => entry.key === MEMORY_KEY
              )?.value ?? "")
            : "";
        let currentEnv: Promise<ReadonlyMap<string, string>> | null = null;
        const readCurrent = () =>
            (currentEnv ??= listEnvVars("application", applicationId, access.ownerId).then(
                (current) => new Map(current.map((entry) => [entry.key, entry.value ?? ""]))
            ));
        const moved = await guardForSave(vars, readCurrent);
        for (const entry of moved) {
            const saved = vars.find((item) => item.key === entry.key);
            if (saved) saved.value = entry.value;
            else vars.push({ ...entry, isSecret: false });
        }
        // A loader held for the old release is the wrong one for a new release or
        // new software: it is let go, and the new release's own is held once the
        // server is up on it.
        if (vars.some((entry) => entry.key === SOFTWARE_KEY || entry.key === "VERSION")) {
            const current = await readCurrent();
            const next = new Map([
                ...current,
                ...vars.map((entry) => [entry.key, entry.value] as const)
            ]);
            for (const key of loaderReleasedBy(
                (name) => current.get(name) ?? "",
                (name) => next.get(name) ?? ""
            )) {
                if (!vars.some((entry) => entry.key === key))
                    vars.push({ key, value: "", isSecret: false });
            }
        }

        await setEnvVars("application", install.applicationId, access.ownerId, vars);

        // A mod list that just grew, or a move onto a mod loader, changes what
        // this server needs to hold - so the heap is recomputed with the same
        // save and picked up by the same restart, rather than left at whatever
        // the server was created with until it runs out. Typing a figure by hand
        // is the operator taking that back: the plan stops touching it.
        const memory = await memoryAfterSave(
            parsed.data.installedAppId,
            access.ownerId,
            vars.some(
                (entry) =>
                    entry.key === MEMORY_KEY &&
                    parseMemoryMb(entry.value) !== parseMemoryMb(storedMemory)
            )
        );

        if (restart) await deployApplication(install.applicationId, access.ownerId, user.id);
        // A mod list saved and not applied is the restart card's to offer.
        else if (vars.some((entry) => isModListKey(entry.key))) {
            await markModsChanged(parsed.data.installedAppId).catch(() => undefined);
        }
        // The same value the Rules screen shows. Both screens write the difficulty
        // and they disagreed in whichever direction you were not looking - but only
        // once the container has actually been rebuilt onto it. Saved without a
        // restart it is a value the world picks up whenever it next starts, and the
        // Rules screen must not date it as one the server is playing under.
        const difficulty = vars.find((entry) => entry.key === "DIFFICULTY")?.value;
        if (restart && difficulty && isDifficulty(difficulty)) {
            await rememberDifficulty(parsed.data.installedAppId, difficulty);
        }
        // Either way it is now the difficulty the world should be played under,
        // and the rules pass would otherwise put back the one set before it.
        if (difficulty && isDifficulty(difficulty)) {
            await recordDifficulty(parsed.data.installedAppId, difficulty, user.id);
        }
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return memory ?? {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveTheSettings")
        };
    }
}

/**
 * The heap, after a save that may have changed what the server has to hold.
 *
 * Returns what it changed so the screen can say so - a server that quietly starts
 * using two gigabytes more than it did is a surprise, even when it is the right
 * amount.
 */
async function memoryAfterSave(
    installedAppId: string,
    ownerId: string,
    typedByHand: boolean
): Promise<{ memory: MemoryChange } | { memoryFixed: true } | null> {
    const context = await planContextFor(installedAppId, ownerId);
    if (!context) return null;
    if (typedByHand) {
        if (memoryMode(readInstallConfig(context.config)[MEMORY_MODE_KEY]) !== "auto") return null;
        const fixed = await patchInstallConfig(installedAppId, { [MEMORY_MODE_KEY]: "fixed" })
            .then(() => true)
            .catch(() => false);
        return fixed ? { memoryFixed: true } : null;
    }
    const memory = await applyPlannedMemory(context).catch(() => null);
    return memory ? { memory } : null;
}

/**
 * Who decides this server's heap, and how far it may go.
 *
 * Automatic is Polaris keeping it in step with the server: the loader, the mods
 * on the list, the people who actually play on it, never past the ceiling set
 * here and never past what the machine can spare. Fixed is the figure under
 * Settings and nothing else - which is what every server made before this had,
 * and what a server keeps until somebody asks for otherwise.
 */
export async function setMemoryPlanAction(
    installedAppId: string,
    input: { mode: "auto" | "fixed"; ceilingMb: number }
): Promise<{ plan?: MemoryPlanView; error?: string }> {
    const parsed = memoryPlanSchema.safeParse({ installedAppId, ...input });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheValues")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        await patchInstallConfig(parsed.data.installedAppId, {
            [MEMORY_MODE_KEY]: parsed.data.mode,
            [MEMORY_CEILING_KEY]: parsed.data.ceilingMb
        });
        const context = await planContextFor(parsed.data.installedAppId, access.ownerId);
        if (context && parsed.data.mode === "auto") {
            await applyPlannedMemory(context).catch(() => null);
        }
        await recordAudit({
            actorId: user.id,
            action: "game.memory-plan",
            targetType: "installed-app",
            targetId: parsed.data.installedAppId,
            metadata: { mode: parsed.data.mode, ceilingMb: parsed.data.ceilingMb }
        });
        revalidatePath(`/game-servers/${parsed.data.installedAppId}`);
        return await readMemoryPlanAction(parsed.data.installedAppId);
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSaveThePlan")
        };
    }
}

const memoryPlanSchema = z.object({
    installedAppId: z.string().uuid(),
    mode: z.enum(["auto", "fixed"]),
    /** Bounded here as well as in the form: the ceiling is what stops a plan from
     *  taking a machine down, so it cannot be a number somebody posted. */
    ceilingMb: z.number().int().min(1536).max(65536)
});

/** What the memory card shows: who decides, the ceiling, what the server has now,
 *  and what the plan makes of it. */
export interface MemoryPlanView {
    readonly mode: "auto" | "fixed";
    readonly ceilingMb: number;
    readonly currentMb: number;
    readonly plannedMb: number;
    readonly reason: string;
}

export async function readMemoryPlanAction(
    installedAppId: string
): Promise<{ plan?: MemoryPlanView; error?: string }> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatServerDoesNotExist") };
    try {
        const { access } = await requireGameServer("games.read", parsed.data);
        const context = await planContextFor(parsed.data, access.ownerId);
        if (!context)
            return { error: (await gameWords("minecraft"))("errors.thisServerHasNotBeen") };
        const planned = await plannedMemoryFor(context);
        if (!planned)
            return { error: (await gameWords("minecraft"))("errors.thisServerHasNoHeap") };
        const config = readInstallConfig(context.config);
        return {
            plan: {
                mode: memoryMode(config[MEMORY_MODE_KEY]),
                ceilingMb: memoryCeilingMb(config[MEMORY_CEILING_KEY]),
                currentMb: planned.currentMb,
                plannedMb: planned.wantedMb,
                reason: planned.reason
            }
        };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadThePlan")
        };
    }
}
/**
 * What the world is being played under.
 *
 * A read, so it is `games.read`: an operator who may look at a server may see
 * whether deaths cost people their inventory. Changing one is `games.manage`
 * below.
 */
export async function readWorldRulesAction(
    installedAppId: string
): Promise<{ rules?: WorldRules; error?: string }> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatServerDoesNotExist") };
    try {
        const { access } = await requireGameServer("games.read", parsed.data);
        return { rules: await readRulesFor(access.ownerId, parsed.data) };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadTheRules")
        };
    }
}

/**
 * The rules as Polaris has them, without asking the server - what the screen
 * paints with before the live read answers.
 */
export async function storedWorldRulesAction(
    installedAppId: string
): Promise<{ rules?: WorldRules; error?: string }> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatServerDoesNotExist") };
    try {
        await requireGameServer("games.read", parsed.data);
        return { rules: await storedRulesFor(parsed.data) };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotReadTheRules")
        };
    }
}

/**
 * Change one rule while the server keeps running.
 *
 * Deliberately not a form with a Save button: every rule here takes effect the
 * instant the server is told, so a screen that batched them would be inventing a
 * pending state the game does not have. The value that comes back is the server's
 * own, which is what the screen then shows.
 */
export async function setWorldRuleAction(
    installedAppId: string,
    rule: string,
    value: string
): Promise<{ value?: string; queued?: boolean; error?: string }> {
    const parsed = z
        .object({
            installedAppId: z.string().uuid(),
            rule: z.string().trim().min(1).max(64),
            value: z.string().trim().min(1).max(16)
        })
        .safeParse({ installedAppId, rule, value });
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.checkTheValueAndTry") };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const applied = await setWorldRule(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.rule,
            parsed.data.value,
            user.id
        );
        await recordAudit({
            actorId: user.id,
            action: "minecraft.gamerule",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { rule: parsed.data.rule, value: applied.value, queued: applied.queued }
        });
        return { value: applied.value, queued: applied.queued };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeThatRule")
        };
    }
}

/**
 * The environment the container is built with, brought into line with a value
 * that is already in force.
 *
 * Deliberately no redeploy: the change has happened, nobody is disconnected, and
 * all this does is stop the next restart handing the world back the difficulty it
 * was first built with. Without it the two disagree the moment somebody uses this
 * screen - which is exactly what was reported: Rules said normal and Settings
 * still said easy.
 */
async function writeDifficultyEnv(
    install: { applicationId: string | null; catalogId: string },
    ownerId: string,
    difficulty: string
): Promise<void> {
    if (!install.applicationId) return;
    const manifest = findApp(install.catalogId);
    const field = manifest
        ? tunableEnvVars(manifest).find((entry) => entry.key === "DIFFICULTY")
        : undefined;
    // A catalog that does not declare it, or declares it as something this value
    // does not fit, is not a thing to force: the live change stands on its own.
    if (!field || !isAllowedEnvValue(field, difficulty)) return;
    await setEnvVars("application", install.applicationId, ownerId, [
        { key: "DIFFICULTY", value: difficulty, isSecret: false }
    ]);
}

/** The difficulty, live. `server.properties` carries one too, and changing that
 *  one rebuilds the container - this does not. */
export async function setWorldDifficultyAction(
    installedAppId: string,
    difficulty: string
): Promise<{ queued?: boolean; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), difficulty: z.enum(DIFFICULTIES) })
        .safeParse({ installedAppId, difficulty });
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatIsNotADifficulty") };
    try {
        const { user, access } = await requireGameServer(
            "games.manage",
            parsed.data.installedAppId
        );
        const changed = await setWorldDifficulty(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.difficulty,
            user.id
        );
        // Recorded the moment it is in force, and before anything that can fail
        // afterwards. The world is being played under it from here on, so whether
        // the record exists must not depend on the housekeeping below succeeding.
        await recordAudit({
            actorId: user.id,
            action: "minecraft.difficulty",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { difficulty: parsed.data.difficulty, queued: changed.queued }
        });
        // After the live change, and reported separately: the difficulty they
        // asked for is in force either way, and what a failure here costs is the
        // next restart rather than this one.
        try {
            await writeDifficultyEnv(access.install, access.ownerId, parsed.data.difficulty);
        } catch {
            return {
                error: (await gameWords("minecraft"))("errors.theDifficultyChangedButPolaris")
            };
        }
        return { queued: changed.queued };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeTheDifficulty")
        };
    }
}

/** One stack as a screen holds it, for a write that says what it believed. */
const stackSchema = z.object({
    slot: z.number().int().min(-128).max(127),
    id: z.string().trim().min(1).max(128),
    count: z.number().int().min(1).max(127),
    data: z
        .object({ era: z.enum(["components", "tag"]), snbt: z.string().min(2).max(4096) })
        .nullable()
        .default(null)
});

const moveSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    from: z.number().int().min(-128).max(127),
    to: z.number().int().min(-128).max(127),
    /** What the screen was showing in each of the two slots. The server compares
     *  before it writes, so a stale dialog refuses instead of destroying. */
    expected: z.object({ from: stackSchema.nullable(), to: stackSchema.nullable() }),
    /** Fewer than the stack holds splits it, which needs an empty target. */
    count: z.number().int().min(1).max(127).optional()
});

export type MoveSlotInput = z.infer<typeof moveSchema>;

/** Move a stack from one slot to another, swapping with what is in the way. */
export async function moveInventorySlotAction(input: MoveSlotInput): Promise<{ error?: string }> {
    const parsed = moveSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.moderate",
            parsed.data.installedAppId
        );
        await moveStack(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.player,
            parsed.data.from,
            parsed.data.to,
            parsed.data.expected,
            parsed.data.count
        );
        await recordAudit({
            actorId: user.id,
            action: "minecraft.inventory-move",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.player, from: parsed.data.from, to: parsed.data.to }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotMoveThatStack")
        };
    }
}

const enchantSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    slot: z.number().int().min(-128).max(127),
    /** What the screen was showing in the slot. The server compares before it
     *  writes, so a stack that moved or changed is left alone. */
    expected: stackSchema,
    enchant: enchantmentSetSchema
});

export type EnchantStackInput = z.input<typeof enchantSchema>;

/**
 * Give the stack in one slot exactly this set of enchantments: added, leveled,
 * removed, or none at all. Only while the player is on.
 */
export async function enchantInventoryStackAction(
    input: EnchantStackInput
): Promise<{ item?: InventoryItem; error?: string }> {
    const parsed = enchantSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, slot, expected, enchant } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        if (!(await isPlayerOnline(access.ownerId, installedAppId, player)))
            return { error: (await gameWords("minecraft"))("enchant.offline", { name: player }) };
        const item = await enchantPlayerStack(
            { ownerId: access.ownerId, installedAppId, actorId: user.id, player },
            slot,
            expected,
            enchant.enchantments
        );
        return { item };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("enchant.failed")
        };
    }
}

/** How this server writes enchantments and which it has, for the dialog to
 *  offer only those. An error, rather than a guess, for one that has none. */
export async function enchantContextAction(
    installedAppId: string
): Promise<{ available?: string[]; format?: EnchantFormat; error?: string }> {
    const parsed = z.string().uuid().safeParse(installedAppId);
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.checkTheDetailsAndTry") };
    try {
        const { access } = await requireGameServer("games.moderate", parsed.data);
        const context = await withServerContainer(access.ownerId, parsed.data, (server) =>
            enchantContextOf(server)
        );
        return { available: context.available, format: context.format };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("enchant.failed")
        };
    }
}

const slotItemSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    slot: z.number().int().min(-128).max(127),
    item: itemIdSchema,
    count: z.number().int().min(1).max(64),
    /** Put on it as it goes in. Absent for the plain item. */
    enchant: enchantmentSetSchema.optional()
});

export type SlotItemInput = z.input<typeof slotItemSchema>;

/**
 * Put an item in a slot.
 *
 * Queued instead when the player is not on: the command needs them present, and
 * an operator deciding at four in the afternoon should not have to come back and
 * remember it.
 */
export async function setInventorySlotAction(
    input: SlotItemInput
): Promise<{ queued?: true; error?: string }> {
    const parsed = slotItemSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, slot, item, count, enchant } = parsed.data;
    const enchantments = enchant?.enchantments ?? [];
    const enchanted = enchantments.length > 0 ? { enchantments } : {};
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        if (!(await isPlayerOnline(access.ownerId, installedAppId, player))) {
            await queueAction({
                installedAppId,
                username: player,
                payload: { kind: "set-slot", slot, item, count, ...enchanted },
                requestedById: user.id
            });
            return { queued: true };
        }
        await giveToSlot(access.ownerId, installedAppId, player, slot, item, count, enchantments);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.inventory-set",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: { player, slot, item, count, ...enchanted }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotPutThatIn")
        };
    }
}

/** Empty one slot. */
export async function clearInventorySlotAction(
    installedAppId: string,
    player: string,
    slot: number
): Promise<{ error?: string }> {
    const parsed = z
        .object({
            installedAppId: z.string().uuid(),
            player: playerNameSchema,
            slot: z.number().int()
        })
        .safeParse({ installedAppId, player, slot });
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    try {
        const { user, access } = await requireGameServer(
            "games.moderate",
            parsed.data.installedAppId
        );
        await clearSlot(
            access.ownerId,
            parsed.data.installedAppId,
            parsed.data.player,
            parsed.data.slot
        );
        await recordAudit({
            actorId: user.id,
            action: "minecraft.inventory-clear",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { player: parsed.data.player, slot: parsed.data.slot }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotEmptyThatSlot")
        };
    }
}

const takeSchema = z.object({
    installedAppId: z.string().uuid(),
    player: playerNameSchema,
    item: itemIdSchema,
    /** A total, not a stack, and the same ceiling giving has: taking back what was
     *  just handed over is the commonest reason to reach for this, so a lower
     *  limit here would refuse the mirror of an amount the panel accepted. */
    count: z.number().int().min(1).max(2304)
});

/** Take a number of one item away, wherever it is in the bag. Queued when the
 *  player is not on. */
export async function clearPlayerItemAction(
    input: z.infer<typeof takeSchema>
): Promise<{ queued?: true; output?: string; error?: string }> {
    const parsed = takeSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player, item, count } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const done = await takePlayerItems(
            { ownerId: access.ownerId, installedAppId, actorId: user.id, player },
            item,
            count
        );
        return done.queued ? { queued: true } : { output: done.output };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotTakeThatAway")
        };
    }
}

/** Empty everything a player carries. Queued when the player is not on. */
export async function clearPlayerInventoryAction(input: {
    installedAppId: string;
    player: string;
}): Promise<{ queued?: true; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), player: playerNameSchema })
        .safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, player } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        const done = await emptyPlayerInventory({
            ownerId: access.ownerId,
            installedAppId,
            actorId: user.id,
            player
        });
        return done.queued ? { queued: true } : {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotEmptyTheInventory")
        };
    }
}

const transferStackSchema = z.object({
    installedAppId: z.string().uuid(),
    from: playerNameSchema,
    to: playerNameSchema,
    slot: z.number().int().min(-128).max(127),
    /** What the screen was showing in that slot. Compared before anything moves. */
    expected: stackSchema.nullable(),
    /** Fewer than the stack sends part of it. */
    count: z.number().int().min(1).max(127).optional()
});

/** Send one stack from one player's bag to another player. Both must be on. */
export async function transferStackAction(
    input: z.infer<typeof transferStackSchema>
): Promise<{ error?: string }> {
    const parsed = transferStackSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, from, to, slot, expected, count } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        await transferStack(access.ownerId, installedAppId, from, to, slot, expected, count);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.inventory-send",
            targetType: "installedApp",
            targetId: installedAppId,
            metadata: {
                from,
                to,
                slot,
                item: expected?.id ?? null,
                count: count ?? expected?.count ?? null
            }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSendThatStack")
        };
    }
}

/** Send everything one player carries to another. Both must be on. */
export async function transferInventoryAction(input: {
    installedAppId: string;
    from: string;
    to: string;
}): Promise<{ moved?: number; kept?: number; error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), from: playerNameSchema, to: playerNameSchema })
        .safeParse(input);
    if (!parsed.success)
        return {
            error:
                (await issueText(parsed.error.issues[0]?.message)) ??
                (await gameWords("minecraft"))("errors.checkTheDetailsAndTry")
        };
    const { installedAppId, from, to } = parsed.data;
    try {
        const { user, access } = await requireGameServer("games.moderate", installedAppId);
        return await sendPlayerInventory(
            { ownerId: access.ownerId, installedAppId, actorId: user.id, player: from },
            to
        );
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotSendTheInventory")
        };
    }
}

/** What is still waiting on this server, for the screen that shows it. */
export async function pendingActionsAction(
    installedAppId: string
): Promise<{ pending: QueuedAction[] }> {
    try {
        await requireGameServer("games.read", installedAppId);
        return { pending: await pendingFor(installedAppId) };
    } catch {
        return { pending: [] };
    }
}

/** Change your mind about something that was waiting. */
export async function cancelQueuedActionAction(
    installedAppId: string,
    id: string
): Promise<{ error?: string }> {
    const parsed = z
        .object({ installedAppId: z.string().uuid(), id: z.string().uuid() })
        .safeParse({ installedAppId, id });
    if (!parsed.success)
        return { error: (await gameWords("minecraft"))("errors.thatIsNotAWaiting") };
    try {
        const { user } = await requireGameServer("games.moderate", parsed.data.installedAppId);
        await cancelAction(parsed.data.installedAppId, parsed.data.id);
        await recordAudit({
            actorId: user.id,
            action: "minecraft.queued-cancel",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { queued: parsed.data.id }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotCancelThat")
        };
    }
}

const serverPackSchema = z.object({
    installedAppId: z.string().uuid(),
    archiveId: z.string().regex(/^[a-f0-9]{64}$/),
    /** What to run when the pack does not say; ignored when it does. */
    software: z.enum(["FORGE", "NEOFORGE", "FABRIC", "QUILT"]).optional()
});

/**
 * Put a server pack somebody uploaded on this server, and restart onto it. The
 * world stays; what the server runs is the pack's.
 */
export async function applyServerPackAction(
    input: z.infer<typeof serverPackSchema>
): Promise<{ error?: string }> {
    const parsed = serverPackSchema.safeParse(input);
    if (!parsed.success) return { error: (await gameWords("minecraft"))("errors.couldNotChangeTheModpack") };
    try {
        const { user, access } = await requireGameServer("games.manage", parsed.data.installedAppId);
        const { applyServerPack } = await import("../../lib/minecraft/archives/apply");
        const pack = await applyServerPack(access.ownerId, parsed.data.installedAppId, user.id, {
            archiveId: parsed.data.archiveId,
            ...(parsed.data.software ? { software: parsed.data.software } : {})
        });
        await recordAudit({
            actorId: user.id,
            action: "games.serverPack",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { archive: pack.id, name: pack.name, loader: pack.loader?.type ?? null }
        });
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("minecraft"))("errors.couldNotChangeTheModpack")
        };
    }
}

const importWorldSchema = z.object({
    installedAppId: z.string().uuid(),
    archiveId: z.string().regex(/^[a-f0-9]{64}$/)
});

/** Play a world somebody uploaded on this server. The current one is kept. */
export async function importWorldAction(
    input: z.infer<typeof importWorldSchema>
): Promise<{ error?: string; level?: string }> {
    const parsed = importWorldSchema.safeParse(input);
    if (!parsed.success) return { error: (await gameWords("games"))("errors.couldNotImportWorld") };
    try {
        const { user, access } = await requireGameServer("games.manage", parsed.data.installedAppId);
        const { importWorld } = await import("../../lib/minecraft/archives/apply");
        const { level } = await importWorld(
            access.ownerId,
            parsed.data.installedAppId,
            user.id,
            parsed.data.archiveId
        );
        await recordAudit({
            actorId: user.id,
            action: "games.worldImport",
            targetType: "installedApp",
            targetId: parsed.data.installedAppId,
            metadata: { archive: parsed.data.archiveId, level }
        });
        return { level };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? await messageText(caught.message)
                    : (await gameWords("games"))("errors.couldNotImportWorld")
        };
    }
}

/** The uploaded server pack this server runs, or null for none. */
export async function serverPackInfoAction(
    installedAppId: string
): Promise<import("../../lib/minecraft/archives/store").ArchiveInfo | null> {
    if (!z.string().uuid().safeParse(installedAppId).success) return null;
    try {
        const { access } = await requireGameServer("games.read", installedAppId);
        const install = await prisma.installedApp.findFirst({
            where: { id: installedAppId, ownerId: access.ownerId },
            select: { applicationId: true }
        });
        if (!install?.applicationId) return null;
        const vars = await listEnvVars("application", install.applicationId, access.ownerId);
        const { archiveOfUrl, readArchive } = await import("../../lib/minecraft/archives/store");
        const named = archiveOfUrl(vars.find((entry) => entry.key === "GENERIC_PACK")?.value);
        return named ? await readArchive(named.id) : null;
    } catch {
        return null;
    }
}
