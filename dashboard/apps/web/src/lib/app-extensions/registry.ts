/**
 * Core's one way to reach an installable app.
 *
 * Each question is asked of every installed extension and answered by the ones
 * that have something to say. The list is read when a question is asked rather
 * than when this module loads, so an app module that itself imports core does
 * not trip over a half-loaded cycle.
 *
 * Server-only.
 */

import type { PartyMatchFacts, TvGames } from "@/lib/app-extensions/types";
import type { GamePlayerJoinFrom } from "@/lib/chat/game-server-card";
import type { ServerNode as AutomationServerNode } from "@/lib/automations/types";
import { bundleClientUrl, withBundleSlot } from "@/lib/app-bundles/code";
import { installedExtensions } from "./installed";
import { findApp } from "@/lib/apps/catalog";
import { appMayProvide, type BusyEvent, type Locale } from "@polaris/core";
import type { OwnTv } from "@polaris/core/tv-compat";
import type { SessionUser } from "@/lib/session";
import { isAppInstalled } from "@/lib/apps/install-presence";
import type { BackupSource } from "@/lib/backups/sources/types";
import type { GamePortRow, GamePortsPage, GamePortsReading } from "@/lib/apps/port-advice";
import type { GamePortsQuery } from "@/lib/apps/game-ports-query";
import type {
    AppApiRoute,
    AppAutomationsFilter,
    AppDeckAction,
    AppExtension,
    AppLanDevice,
    AppTvs,
    LanAddress,
    OutsideWeather,
    TextTranslationOffer,
    AppFavorite,
    AppJob,
    AppMcpTool,
    AppMcpSearchProvider,
    AppRecordHit,
    AppSlot,
    AppWidgetDefinition,
    CallActivityOffer,
    CallPartySeat,
    ConnectionsViewer,
    ChatCommandSpec,
    ChatGameLink,
    ExtensionInstall,
    LegacyRunRow,
    GameSanction,
    GameServerSummary,
    GameServerCardFacts,
    PlayedRecently,
    PlayingNow,
    RelayedChannelMessage,
    RelayedChatMessage,
    UpcomingEvent,
    AppNoticeRecordPage,
    AppNoticeRecordQuery
} from "./types";

export type {
    AppAutomationsFilter,
    AppExtension,
    AppJob,
    AppMcpTool,
    AppMcpSearchProvider,
    AppRecordHit,
    AppSlot,
    ChatCommandSpec,
    ChatGameLink,
    ExtensionInstall,
    GameSanction,
    GameServerSummary,
    PlayedRecently,
    PlayingNow,
    RelayedChannelMessage,
    RelayedChatMessage,
    UpcomingEvent
};

function extensions(): readonly AppExtension[] {
    return installedExtensions();
}

/**
 * A job that only runs while its app is installed.
 *
 * Without the app there is nothing it should be doing, and an uninstalled app
 * must not keep reaching into containers or cameras on its own.
 */
export function whileInstalled(
    catalogId: string,
    run: () => Promise<unknown>
): () => Promise<unknown> {
    return async () => {
        if (!(await isAppInstalled(catalogId))) return { skipped: `${catalogId} is not installed` };
        return run();
    };
}

/** Every app's scheduled jobs, each running only while its app is installed. */
/**
 * The automation node types the installed apps contribute. An app that is not
 * installed contributes none, so a run that reaches one of its nodes is refused.
 */
export async function appAutomationNodes(): Promise<AutomationServerNode[]> {
    const lists = await Promise.all(
        extensions().map(async (extension) => {
            if (!extension.automationNodes && !extension.automationSteps) return [];
            if (!(await isAppInstalled(extension.id))) return [];
            const own = (
                extension.automationNodes ? await extension.automationNodes().catch(() => []) : []
            ).filter((node) => appMayProvide(extension.id, "automationNodes", node.type));
            // The steps its manifest declares, checked and run through the host.
            const { manifestStepNodes } = await import("@/lib/automations/app-steps");
            return [...own, ...manifestStepNodes(extension.id, extension.automationSteps)];
        })
    );
    return lists.flat();
}

/**
 * Where each installed app that brings automation nodes draws their settings:
 * its slot of kind `automation-node`, by app id. An app that is not installed is
 * absent, which the editor shows as a node that needs it.
 */
export async function appAutomationNodeSlots(): Promise<Record<string, AppSlot>> {
    const found = await Promise.all(
        extensions().map(async (extension) => {
            if (!extension.automationNodes || !(await isAppInstalled(extension.id))) return null;
            const slot: AppSlot = { app: extension.id, kind: "automation-node", props: null };
            return [extension.id, withBundleSlot(slot)] as const;
        })
    );
    return Object.fromEntries(found.filter((entry) => entry !== null));
}

/** The installed app that draws the simple automation editor, with its slot; null without one. */
export async function appAutomationBuilder(): Promise<{ app: string; slot: AppSlot } | null> {
    for (const extension of extensions()) {
        if (!extension.automationBuilder || !(await isAppInstalled(extension.id))) continue;
        const slot: AppSlot = { app: extension.id, kind: "automation-builder", props: null };
        return { app: extension.id, slot: withBundleSlot(slot) };
    }
    return null;
}

/** The node types of the installed apps that a scene can switch off again. */
export async function appSceneSteps(): Promise<string[]> {
    const lists = await Promise.all(
        extensions().map(async (extension) =>
            extension.sceneSteps && (await isAppInstalled(extension.id))
                ? extension.sceneSteps.filter((type) =>
                      appMayProvide(extension.id, "automationNodes", type)
                  )
                : []
        )
    );
    return lists.flat();
}

/** The runs a moved automation had in its app, before the move; none while the app is away. */
export async function appAutomationHistory(
    app: string,
    legacyRef: string
): Promise<LegacyRunRow[]> {
    const extension = extensions().find((entry) => entry.id === app);
    if (!extension?.automationHistory || !(await isAppInstalled(app))) return [];
    return [...(await extension.automationHistory(legacyRef))];
}

/** What an app warns about in one of its automations; none while it is not installed. */
export async function appAutomationWarnings(
    app: string,
    input: Parameters<NonNullable<AppExtension["automationWarnings"]>>[0]
): Promise<{ node?: string; text: string }[]> {
    const extension = extensions().find((entry) => entry.id === app);
    if (!extension?.automationWarnings || !(await isAppInstalled(app))) return [];
    const found = await extension.automationWarnings(input).catch((error: unknown) => {
        console.error(`polaris: ${app} could not check an automation:`, error);
        return [];
    });
    return [...found];
}

/**
 * What the automations list filtered to one app shows of that app: its name,
 * the name of the thing `ref` names, and its slots. Null when the app is not
 * installed, brings no filter, or has nothing of its own for this viewer.
 */
export async function appAutomationsFilter(
    app: string,
    ref: string | null
): Promise<AppAutomationsFilter | null> {
    const extension = extensions().find((entry) => entry.id === app);
    if (!extension?.automationsFilter || !(await isAppInstalled(app))) return null;
    const found = await extension.automationsFilter(ref).catch((error: unknown) => {
        console.error(`polaris: ${app} could not describe its automations filter:`, error);
        return null;
    });
    if (!found) return null;
    return {
        ...found,
        actions: found.actions ? withBundleSlot(found.actions) : null,
        after: found.after ? withBundleSlot(found.after) : null
    };
}

export function appJobs(): AppJob[] {
    return extensions().flatMap((extension) =>
        (extension.jobs?.() ?? []).map((job) => ({
            ...job,
            run: whileInstalled(extension.id, job.run)
        }))
    );
}

/** The backup source an app provides for a resource kind, if one does. */
export function appBackupSource(kind: BackupSource["kind"]): BackupSource | null {
    for (const extension of extensions()) {
        const source = extension.backupSources?.()[kind];
        if (source && appMayProvide(extension.id, "backupSources", kind)) return source;
    }
    return null;
}

/** Every backup source the apps provide. */
export function appBackupSources(): BackupSource[] {
    return extensions().flatMap((extension) =>
        Object.values(extension.backupSources?.() ?? {}).filter(
            (source): source is BackupSource =>
                Boolean(source) && appMayProvide(extension.id, "backupSources", source!.kind)
        )
    );
}

/** The image an app decides a release runs, or the stored one. */
export function releaseImageFor(
    storedImage: string | undefined,
    env: Readonly<Record<string, string>>
): string | undefined {
    for (const extension of extensions()) {
        const image = extension.releaseImage?.(storedImage, env);
        if (image !== undefined && image !== storedImage) return image;
    }
    return storedImage;
}

/** The environment apps lay over a release that runs this image, every deploy.
 *  Empty when no app has an opinion about it. */
export function releaseEnvFor(
    imageRef: string | undefined,
    env: Readonly<Record<string, string>> = {}
): Record<string, string> {
    return Object.assign(
        {},
        ...extensions().map((extension) => extension.releaseEnv?.(imageRef, env) ?? {})
    );
}

/** Whether an install's settings describe a server that loads plugins. Null when
 *  no app knows the catalog app. */
export function isPluginServer(
    catalogId: string,
    env: ReadonlyMap<string, string>
): boolean | null {
    for (const extension of extensions()) {
        const answer = extension.pluginServer?.(catalogId, env);
        if (answer !== null && answer !== undefined) return answer;
    }
    return null;
}

/** Let every app write out what only lives in memory before an install stops. */
export async function beforeInstallStops(ownerId: string, installedAppId: string): Promise<void> {
    for (const extension of extensions()) await extension.beforeStop?.(ownerId, installedAppId);
}

/** Some of an install's files are still where they were, so the rows that find
 *  them must not be purged yet. */
export class InstallFilesLeftError extends Error {
    public constructor(public readonly extensionIds: readonly string[]) {
        super(`Files of this install are still left by ${extensionIds.join(", ")}`);
        this.name = "InstallFilesLeftError";
    }
}

/** Let every app remove the files an install wrote before its rows are purged.
 *  One app failing does not keep the others from removing theirs, but it is
 *  reported once they all ran, with `InstallFilesLeftError`. */
export async function purgeInstallFiles(installedAppId: string): Promise<void> {
    const failed: string[] = [];
    for (const extension of extensions()) {
        await extension.purgeInstallFiles?.(installedAppId).catch((caught) => {
            console.error(`polaris: ${extension.id} could not remove an install's files:`, caught);
            failed.push(extension.id);
        });
    }
    if (failed.length > 0) throw new InstallFilesLeftError(failed);
}

/** Tell every app an install was started by hand. */
export async function afterInstallStarts(installedAppId: string): Promise<void> {
    for (const extension of extensions()) await extension.afterStart?.(installedAppId);
}

/** Tell every installed app an install was switched on or off; one failing never stops the switch or the others. */
export async function afterInstallPowerSwitched(
    ownerId: string,
    installedAppId: string,
    running: boolean
): Promise<void> {
    for (const extension of extensions()) {
        if (
            !extension.afterPowerSwitched ||
            !(await isAppInstalled(extension.id).catch(() => false))
        )
            continue;
        await extension.afterPowerSwitched(ownerId, installedAppId, running).catch(() => undefined);
    }
}

/** Whether an app takes a service recorded as stopped, found running, as running
 *  again. An app that fails to answer is a no. */
export async function adoptsRunningService(
    ownerId: string,
    applicationId: string
): Promise<boolean> {
    for (const extension of extensions()) {
        const adopted = await extension
            .adoptsRunningService?.(ownerId, applicationId)
            .catch(() => false);
        if (adopted) return true;
    }
    return false;
}

/** Hand a claimed invite's link to the app it belongs to. One app failing does
 *  not stop another, and none of them can fail the account being created. */
export async function claimAppLink(
    claim: Parameters<NonNullable<AppExtension["claimLink"]>>[0]
): Promise<void> {
    for (const extension of extensions()) {
        await extension.claimLink?.(claim).catch((caught: unknown) => {
            console.error("polaris: an invite's link could not be applied:", caught);
        });
    }
}

/** Let every app fold its older install rows into its own. */
export async function adoptAppInstalls(ownerId: string): Promise<void> {
    await Promise.all(extensions().map((extension) => extension.adopt?.(ownerId)));
}

/** The titles of the calendar events this account may read, by id. Empty when
 *  no installed app keeps calendars, or when it could not answer. */
export async function eventTitlesFor(
    userId: string,
    ids: readonly string[]
): Promise<Record<string, string>> {
    for (const extension of await installedWith("eventTitles")) {
        return { ...(await extension.eventTitles!(userId, ids).catch(() => ({}))) };
    }
    return {};
}

/** This account's next events, from the app that keeps calendars, or null when
 *  no installed app does. */
export async function upcomingEventsFor(
    userId: string,
    limit: number
): Promise<UpcomingEvent[] | null> {
    for (const extension of await installedWith("upcomingEvents")) {
        return [...(await extension.upcomingEvents!(userId, limit))];
    }
    return null;
}

/** The busy events reaching a window for these people, from the app that
 *  keeps calendars, or null when no installed app does. */
export async function presenceBusyFor(
    asks: readonly { userId: string; calendarIds: readonly string[] | null; zone: string }[],
    window: { from: Date; to: Date }
): Promise<ReadonlyMap<string, readonly BusyEvent[]> | null> {
    for (const extension of await installedWith("presenceBusy")) {
        return extension.presenceBusy!(asks, window);
    }
    return null;
}

/** The calendars this account may pick for automatic status, or null when no
 *  installed app keeps calendars. */
export async function presenceCalendarsFor(
    userId: string
): Promise<{ id: string; name: string; color: string }[] | null> {
    for (const extension of await installedWith("presenceCalendars")) {
        return [...(await extension.presenceCalendars!(userId))];
    }
    return null;
}

/** What this account pinned inside one installed app, or none. An app that
 *  fails to say leaves the rail without them, never broken. */
export async function appFavorites(appId: string, userId: string): Promise<AppFavorite[]> {
    const extension = (await installedWith("favorites")).find((one) => one.id === appId);
    if (!extension || !appMayProvide(appId, "favorites")) return [];
    try {
        return [...(await extension.favorites!(userId))];
    } catch (caught) {
        console.error(`polaris: ${appId} could not list its favorites:`, caught);
        return [];
    }
}

/** The records the installed apps found for this account, at most `limit`. One
 *  app failing leaves the others' answers standing. */
export async function appRecordHits(
    userId: string,
    query: string,
    limit: number
): Promise<AppRecordHit[]> {
    const lists = await Promise.all(
        (await installedWith("searchRecords"))
            .filter((extension) => appMayProvide(extension.id, "searchRecords"))
            .map(async (extension) => {
                try {
                    return [...(await extension.searchRecords!(userId, query, limit))];
                } catch (caught) {
                    console.error(`polaris: ${extension.id} could not search its records:`, caught);
                    return [];
                }
            })
    );
    return lists.flat().slice(0, limit);
}

/** Every game server this account can see, for the overview. */
export async function gameServerSummaries(userId: string): Promise<GameServerSummary[]> {
    const lists = await Promise.all(
        extensions().map((extension) => extension.gameServerSummaries?.(userId) ?? [])
    );
    return lists.flat();
}

/** One game server's facts for its chat card, from whichever app runs it. */
export async function gameServerCardFacts(
    ownerId: string,
    installedAppId: string
): Promise<GameServerCardFacts | null> {
    for (const extension of extensions()) {
        const facts = await extension.gameServerCard?.(ownerId, installedAppId);
        if (facts) return facts;
    }
    return null;
}

/** The games a Polaris TV can be sent, from whichever installed app offers them. */
export async function tvGames(): Promise<TvGames | null> {
    const [extension] = await installedWith("tvGames");
    return extension?.tvGames ?? null;
}

/** One open party match, from whichever app runs it, or null once it ended. */
export async function partyMatchFacts(
    code: string,
    locale: Locale
): Promise<PartyMatchFacts | null> {
    for (const extension of extensions()) {
        const facts = await extension.partyMatch?.(code, locale);
        if (facts) return facts;
    }
    return null;
}

/** Where one player may connect to a game server from, for their invite card. */
export async function gamePlayerJoinFrom(
    ownerId: string,
    installedAppId: string,
    player: string
): Promise<GamePlayerJoinFrom | null> {
    for (const extension of extensions()) {
        const where = await extension.gamePlayerJoinFrom?.(ownerId, installedAppId, player);
        if (where) return where;
    }
    return null;
}

/** Every card the installed apps offer for the Overview, with the app it is
 *  from. An app that is not installed offers none. */
export async function appWidgetDefinitions(): Promise<
    { readonly app: string; readonly definition: AppWidgetDefinition }[]
> {
    return (await installedWith("overviewWidgets")).flatMap((extension) =>
        (extension.overviewWidgets?.() ?? [])
            .filter((definition) => appMayProvide(extension.id, "overviewCards", definition.kind))
            .map((definition) => ({
                app: extension.id,
                definition
            }))
    );
}

/** Every port a router has to forward for the installed apps. */
export async function forwardedPorts(): Promise<GamePortRow[]> {
    const lists = await Promise.all(
        extensions().map((extension) => extension.forwardedPorts?.() ?? [])
    );
    return lists.flat();
}

/** The Domains card's reading, from the app that forwards ports. Null when none
 *  is installed. */
export async function readForwardedPorts(probe: boolean): Promise<GamePortsReading | null> {
    for (const extension of extensions()) {
        if (extension.readForwardedPorts) return extension.readForwardedPorts(probe);
    }
    return null;
}

/** One page of the Ports list, from the app that forwards ports. Null when none
 *  is installed or it cannot page. */
export async function readForwardedPortsPage(
    query: GamePortsQuery,
    probe: boolean
): Promise<GamePortsPage | null> {
    for (const extension of extensions()) {
        if (extension.readForwardedPortsPage) return extension.readForwardedPortsPage(query, probe);
    }
    return null;
}

/** What an app shows on the firewall for a service it runs. */
export async function firewallSlot(
    ownerId: string,
    applicationId: string
): Promise<AppSlot | null> {
    for (const extension of extensions()) {
        const slot = await extension.firewallSlot?.(ownerId, applicationId);
        if (slot) return withBundleSlot(slot);
    }
    return null;
}

/** Start what each app runs from boot. */
export function bootApps(): void {
    for (const extension of extensions()) {
        try {
            extension.onBoot?.();
        } catch (error) {
            console.error(`polaris: ${extension.id} could not start:`, error);
        }
    }
}

/** The installed apps that can show a Chat message inside a game. */
async function chatRelays(): Promise<AppExtension[]> {
    const offering = extensions().filter((extension) => extension.relayChatMessage);
    const installed = await Promise.all(offering.map((extension) => isAppInstalled(extension.id)));
    return offering.filter((_, index) => installed[index]);
}

/** Whether this account can make one of an installed app's declared notification
 *  choices yet. An app that does not say can always be chosen; one that fails to
 *  answer cannot. */
export async function notificationSettingReady(
    appId: string,
    settingId: string,
    userId: string
): Promise<boolean> {
    const extension = extensions().find((one) => one.id === appId);
    if (!extension?.notificationSettingReady) return true;
    return extension.notificationSettingReady(settingId, userId).catch(() => false);
}

/** Whether one of an installed app's declared choices already acts on this account,
 *  by the app's own answer: a player a game server knows gets Chat messages there
 *  without being able to open the app. False for an app that does not say. */
export async function notificationSettingInUse(
    appId: string,
    settingId: string,
    userId: string
): Promise<boolean> {
    const extension = extensions().find((one) => one.id === appId);
    if (!extension?.notificationSettingReady || !(await isAppInstalled(appId).catch(() => false)))
        return false;
    return extension.notificationSettingReady(settingId, userId).catch(() => false);
}

/**
 * The accounts any installed app could show a Chat message to in a game right
 * now, or null when one of them cannot say (an older version of it), and then
 * the caller has to look wider. An app that fails to answer counts as unable.
 */
export async function chatRelayAccounts(): Promise<Set<string> | null> {
    const accounts = new Set<string>();
    for (const extension of await chatRelays()) {
        if (!extension.chatRelayAccounts) return null;
        const playing = await extension.chatRelayAccounts().catch(() => null);
        if (!playing) return null;
        for (const userId of playing) accounts.add(userId);
    }
    return accounts;
}

/** What hands one message to every app that can show it in a game, resolved
 *  once however many readers it goes to, or null when no installed app can. One
 *  app failing does not stop another, and none of them can fail the message. */
export async function chatRelayer(): Promise<
    ((message: RelayedChatMessage) => Promise<void>) | null
> {
    const relays = await chatRelays();
    if (relays.length === 0) return null;
    return async (message) => {
        for (const extension of relays) {
            await extension.relayChatMessage?.(message).catch((caught: unknown) => {
                console.error("polaris: a message could not be shown in a game:", caught);
            });
        }
    };
}

/**
 * Who of these accounts is playing on a server an installed app runs, one visit
 * each - the earliest, when somebody is somehow on two at once.
 *
 * One app failing is that app saying nothing, never the presence around it
 * failing: this is asked on every refresh of every face on a screen.
 */
export async function playingNowFor(userIds: readonly string[]): Promise<Map<string, PlayingNow>> {
    const found = new Map<string, PlayingNow>();
    if (userIds.length === 0) return found;
    const offering = extensions().filter((extension) => extension.playingNow);
    for (const extension of offering) {
        if (!(await isAppInstalled(extension.id).catch(() => false))) continue;
        const playing = await extension.playingNow!(userIds).catch((caught: unknown) => {
            console.error(`polaris: ${extension.id} could not say who is playing:`, caught);
            return [];
        });
        for (const visit of playing) {
            const held = found.get(visit.userId);
            if (!held || visit.since < held.since) found.set(visit.userId, visit);
        }
    }
    return found;
}

/**
 * The servers an installed app runs that one account played on lately, newest
 * first. One app failing is that app saying nothing, as with `playingNowFor`.
 */
export async function playedRecentlyFor(
    userId: string,
    since: Date,
    limit: number
): Promise<PlayedRecently[]> {
    const found: PlayedRecently[] = [];
    for (const extension of await installedWith("playedRecently")) {
        const played = await extension.playedRecently!(userId, since, limit).catch(
            (caught: unknown) => {
                console.error(`polaris: ${extension.id} could not say who played lately:`, caught);
                return [];
            }
        );
        found.push(...played);
    }
    return found.sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime()).slice(0, limit);
}

/** The televisions the installed apps know that this account reaches. */
export async function appTvs(viewer: import("@/lib/session").SessionUser): Promise<AppTvs> {
    const found = await Promise.all(
        (await installedWith("tvsOnNetwork")).map((extension) =>
            extension.tvsOnNetwork!(viewer).catch((caught: unknown) => {
                console.error(`polaris: ${extension.id} could not list its TVs:`, caught);
                return { tvs: [], network: false };
            })
        )
    );
    return { tvs: found.flatMap((one) => one.tvs), network: found.some((one) => one.network) };
}

/** Switch on a TV `appTvs` listed. Null when no installed app can. */
export async function powerOnAppTv(
    viewer: import("@/lib/session").SessionUser,
    id: string,
    open?: string
): Promise<{ readonly error?: string } | null> {
    for (const extension of await installedWith("powerOnTv")) {
        const answer = await extension.powerOnTv!(viewer, id, open).catch((caught: unknown) => {
            console.error(`polaris: ${extension.id} could not switch a TV on:`, caught);
            return null;
        });
        if (answer) return answer;
    }
    return null;
}

/** What the installed apps know these machines on the network as. */
export async function appLanDevices(
    addresses: readonly LanAddress[]
): Promise<(AppLanDevice & { app: string })[]> {
    if (addresses.length === 0) return [];
    const found = await Promise.all(
        (await installedWith("lanDevices")).map(async (extension) => {
            const own = await extension.lanDevices!(addresses).catch((caught: unknown) => {
                console.error(
                    `polaris: ${extension.id} could not say what is on its network:`,
                    caught
                );
                return [];
            });
            const app = findApp(extension.id)?.name ?? extension.id;
            // A link somebody else's code made: only a path of this dashboard is followed.
            return own.filter((one) => /^\/(?!\/)/.test(one.href)).map((one) => ({ ...one, app }));
        })
    );
    return found.flat();
}

/** One page of an installed app's records a notice may open; null when it offers none. */
export async function appNoticeRecords(
    app: string,
    user: SessionUser,
    ask: AppNoticeRecordQuery
): Promise<AppNoticeRecordPage | null> {
    const extension = (await installedWith("noticeRecords")).find((one) => one.id === app);
    return extension ? extension.noticeRecords!(user, ask) : null;
}

/** The televisions this account has in the installed apps. */
export async function appTelevisions(user: SessionUser): Promise<OwnTv[]> {
    const found = await Promise.all(
        (await installedWith("televisions")).map(async (extension) => {
            const own = await extension.televisions!(user).catch((caught: unknown) => {
                console.error(`polaris: ${extension.id} could not list its televisions:`, caught);
                return [];
            });
            const app = findApp(extension.id)?.name ?? extension.id;
            // A link somebody else's code made: only a path of this dashboard is followed.
            return own.filter((one) => /^\/(?!\/)/.test(one.href)).map((one) => ({ ...one, app }));
        })
    );
    return found.flat();
}

/** The installed apps that have a say about this hook. */
/** The installed app that can ask a game server of this edition how it is. */
export async function gamePinger(edition: string) {
    for (const extension of await installedWith("gamePings")) {
        const pings = await extension.gamePings!().catch(() => null);
        if (pings && Object.hasOwn(pings, edition)) return pings[edition]!;
    }
    return null;
}

async function installedWith(hook: keyof AppExtension): Promise<AppExtension[]> {
    const offering = extensions().filter((extension) => extension[hook]);
    const installed = await Promise.all(offering.map((extension) => isAppInstalled(extension.id)));
    return offering.filter((_, index) => installed[index]);
}

/**
 * The apps whose host surfaces come only from their manifest: every app the
 * published catalog delivers, and any app that declares MCP tools or search
 * in one. Their shape and gate are checked before the bundle loads, so what a
 * bundle builds without declaring it is dropped (docs/addons-delivery.md).
 * Apps built into this image keep building theirs in code: the runnable list
 * also holds the image's own entries, so those are taken back out here, or
 * game servers, places and calendar lose every tool on a production image.
 */
async function deliveredAppIds(): Promise<ReadonlySet<string>> {
    const [core, { runnableIds, carriedApps }] = await Promise.all([
        import("@polaris/core"),
        import("@/lib/apps/runtime-catalog")
    ]);
    const carried = carriedApps();
    return new Set([
        ...runnableIds().filter((id) => !carried.has(id)),
        ...core.appMcpToolDefinitions().map((tool) => tool.app),
        ...core.appMcpSearchDefinitions().map((provider) => provider.app)
    ]);
}

/**
 * The MCP tools the installed apps offer, each with the app it came from.
 *
 * Asked on every call rather than kept: an app uninstalled a moment ago must
 * stop answering at once, and what is installed is already cached for a few
 * seconds by `isAppInstalled`. One app failing to say leaves its tools out and
 * never anybody else's.
 */
export async function appMcpTools(): Promise<{ app: string; tool: AppMcpTool }[]> {
    const [withTools, withHandlers, { manifestMcpTools }, delivered] = await Promise.all([
        installedWith("mcpTools"),
        installedWith("mcpToolHandlers"),
        import("@/lib/mcp/app-manifest-tools"),
        deliveredAppIds()
    ]);
    const extensionsOf = new Map(
        [...withTools, ...withHandlers].map((extension) => [extension.id, extension])
    );
    const lists = await Promise.all(
        [...extensionsOf.values()].map(async (extension) => {
            try {
                const coded = delivered.has(extension.id)
                    ? []
                    : ((await extension.mcpTools?.()) ?? []);
                const declared = manifestMcpTools(extension.id, extension.mcpToolHandlers);
                return [...coded, ...declared].map((tool) => ({ app: extension.id, tool }));
            } catch (caught) {
                console.error(`polaris: ${extension.id} could not list its MCP tools:`, caught);
                return [];
            }
        })
    );
    return lists.flat();
}

/**
 * The keys and dials the installed apps offer a Stream Deck. Asked on every
 * call, like the tools they are bound to; one app failing to say leaves its
 * actions out and never anybody else's.
 */
export async function appDeckActions(): Promise<AppDeckAction[]> {
    const lists = await Promise.all(
        (await installedWith("deckActions")).map(async (extension) => {
            try {
                return ((await extension.deckActions?.()) ?? []).filter((action) =>
                    appMayProvide(extension.id, "deckActions", action.id)
                );
            } catch (caught) {
                console.error(`polaris: ${extension.id} could not list its deck actions:`, caught);
                return [];
            }
        })
    );
    return lists.flat();
}

/**
 * What a person reads for each installed app's MCP tools, by tool name, in
 * their language. One app failing to say leaves its tools to their English
 * titles and never anybody else's.
 */
/** The games installed apps offer inside a call, in the reader's language. An
 *  app that cannot answer offers none rather than taking the others down. */
export async function callActivityGames(locale: Locale): Promise<CallActivityOffer[]> {
    const games: CallActivityOffer[] = [];
    for (const extension of await installedWith("callActivities")) {
        try {
            for (const game of await extension.callActivities!(locale)) {
                const slot: AppSlot = {
                    app: extension.id,
                    kind: "call-activity",
                    props: { gameId: game.id }
                };
                const cover: AppSlot = {
                    app: extension.id,
                    kind: "game-cover",
                    props: { gameId: game.id }
                };
                games.push({ ...game, slot: withBundleSlot(slot), cover: withBundleSlot(cover) });
            }
        } catch (caught) {
            console.error(`polaris: ${extension.id} could not list its call games:`, caught);
        }
    }
    return games;
}

/** The reader's seat in the match a call plays one of this app's party games
 *  in, or a refusal when the app no longer offers it. */
export async function callPartySeat(
    appId: string,
    key: string,
    gameId: string,
    person: { readonly id: string; readonly name: string; readonly locale?: string }
): Promise<CallPartySeat> {
    const extension = (await installedWith("callPartySeat")).find((each) => each.id === appId);
    if (!extension) return { refused: "busy" };
    return extension.callPartySeat!(key, gameId, person);
}

export async function appMcpToolLabels(locale: Locale): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    for (const extension of await installedWith("mcpToolLabels")) {
        try {
            const own = await extension.mcpToolLabels!(locale);
            for (const [name, label] of Object.entries(own)) labels.set(name, label);
        } catch (caught) {
            console.error(`polaris: ${extension.id} could not name its MCP tools:`, caught);
        }
    }
    return labels;
}

/**
 * The search providers the installed apps offer `polaris_search`, each with
 * the app it came from. Asked on every call, as the tools are; one app
 * failing to say leaves its providers out and never anybody else's.
 */
export async function appMcpSearchProviders(): Promise<
    { app: string; provider: AppMcpSearchProvider }[]
> {
    const [withSearch, withHandlers, { manifestMcpSearchProviders }, delivered] = await Promise.all(
        [
            installedWith("mcpSearch"),
            installedWith("mcpSearchHandlers"),
            import("@/lib/mcp/app-manifest-search"),
            deliveredAppIds()
        ]
    );
    const extensionsOf = new Map(
        [...withSearch, ...withHandlers].map((extension) => [extension.id, extension])
    );
    const lists = await Promise.all(
        [...extensionsOf.values()].map(async (extension) => {
            try {
                // A delivered app is searched only through what its manifest declares.
                const coded = delivered.has(extension.id)
                    ? []
                    : ((await extension.mcpSearch?.()) ?? []);
                const declared = manifestMcpSearchProviders(
                    extension.id,
                    extension.mcpSearchHandlers
                );
                return [...coded, ...declared].map((provider) => ({ app: extension.id, provider }));
            } catch (caught) {
                console.error(`polaris: ${extension.id} could not list its search:`, caught);
                return [];
            }
        })
    );
    return lists.flat();
}

/**
 * The MCP resources and prompts the installed apps declare in their manifests.
 * Asked on every request, like the tools; a prompt is the manifest's words, so
 * it needs only the app installed, a resource also its bundle's handlers.
 */
export async function appMcpServerFeatures(): Promise<
    import("@/lib/mcp/resources").McpServerFeatures
> {
    const [core, { manifestMcpResources, manifestMcpPrompts }] = await Promise.all([
        import("@polaris/core"),
        import("@/lib/mcp/app-manifest-resources")
    ]);
    const apps = [
        ...new Set([
            ...core.appMcpResourceDefinitions().map((resource) => resource.app),
            ...core.appMcpPromptDefinitions().map((prompt) => prompt.app)
        ])
    ];
    if (apps.length === 0) return { resources: [], prompts: [] };
    const installed = new Set(
        (
            await Promise.all(
                apps.map(async (app) =>
                    (await isAppInstalled(app).catch(() => false)) ? app : null
                )
            )
        ).filter((app): app is string => app !== null)
    );
    const handlersOf = new Map(
        extensions().map((extension) => [extension.id, extension.mcpResourceHandlers])
    );
    return {
        resources: [...installed].flatMap((app) => manifestMcpResources(app, handlersOf.get(app))),
        prompts: [...installed].flatMap((app) => manifestMcpPrompts(app))
    };
}

/** What the installed apps have linked to these Chat conversations. One app
 *  failing leaves the others' badges, and never the conversations, standing. */
export async function chatGameLinks(channelIds: readonly string[]): Promise<ChatGameLink[]> {
    if (channelIds.length === 0) return [];
    const lists = await Promise.all(
        (await installedWith("chatGameLinks")).map((extension) =>
            (extension.chatGameLinks?.(channelIds) ?? Promise.resolve([])).catch(
                (caught: unknown) => {
                    console.error(`polaris: ${extension.id} could not say what it links:`, caught);
                    return [] as readonly ChatGameLink[];
                }
            )
        )
    );
    return lists.flat();
}

/** Every installed app's answers to a command written in a conversation. */
/** What answers an app's declared Chat command, while the app is installed; null otherwise. */
export async function appChatCommandHandler(
    app: string,
    name: string
): Promise<import("./types").AppChatCommandHandler | null> {
    const extension = (await installedWith("chatCommandHandlers")).find((one) => one.id === app);
    const handlers = await extension?.chatCommandHandlers?.().catch((caught: unknown) => {
        console.error(`polaris: ${app} could not load its Chat commands:`, caught);
        return null;
    });
    return handlers?.[name] ?? null;
}

export async function answerChatCommand(input: {
    readonly channelId: string;
    readonly command: string;
}): Promise<string[]> {
    const answers: string[] = [];
    for (const extension of await installedWith("answerChatCommand")) {
        const said = await extension.answerChatCommand?.(input).catch((caught: unknown) => {
            console.error(`polaris: ${extension.id} could not answer a command:`, caught);
            return [] as readonly string[];
        });
        answers.push(...(said ?? []));
    }
    return answers;
}

/** What hands a channel's message to every app that shows linked channels to
 *  everybody in a game, or null when no installed app can. Never fails. */
export async function channelRelayer(): Promise<
    ((message: RelayedChannelMessage) => Promise<void>) | null
> {
    const relays = await installedWith("relayChannelMessage");
    if (relays.length === 0) return null;
    return async (message) => {
        for (const extension of relays) {
            await extension.relayChannelMessage?.(message).catch((caught: unknown) => {
                console.error("polaris: a channel message could not be shown in a game:", caught);
            });
        }
    };
}

/**
 * Whether an installed app shows this conversation's messages to everybody in
 * a game right now. An app that fails to say counts as not showing it, so the
 * game bridge never reaches a conversation on an error.
 */
export async function channelShownInGame(channelId: string): Promise<boolean> {
    for (const extension of await installedWith("showsChatChannel")) {
        if (await extension.showsChatChannel!(channelId).catch(() => false)) return true;
    }
    return false;
}

/** Whether this account reaches an app it holds no permission for. */
export async function appReaches(appId: string, userId: string): Promise<boolean> {
    const extension = extensions().find((entry) => entry.id === appId);
    return extension?.reaches ? extension.reaches(userId) : false;
}

/**
 * What the installed apps add to a connections hub, in registry order. One
 * app failing to answer leaves its section out and never anybody else's.
 */
export async function connectionsSlots(viewer: ConnectionsViewer): Promise<AppSlot[]> {
    const offering = await installedWith("connectionsSlot");
    const answers = await Promise.all(
        offering.map((extension) =>
            (extension.connectionsSlot?.(viewer) ?? Promise.resolve(null)).catch(
                (caught: unknown) => {
                    console.error(
                        `polaris: ${extension.id} could not draw its connections:`,
                        caught
                    );
                    return null;
                }
            )
        )
    );
    return answers.filter((slot): slot is AppSlot => slot !== null).map(withBundleSlot);
}

/** The panel an app draws on one of its installs' pages. */
export async function installedPanelSlot(install: ExtensionInstall): Promise<AppSlot | null> {
    // Every app is asked at once rather than in turn, so the page waits for the
    // slowest answer instead of the sum of them. The first in order still wins,
    // and a failure still fails the call only if it comes before the winner: the
    // ones after it are left to settle on their own.
    const asked = extensions().map((extension) => extension.installedPanelSlot?.(install) ?? null);
    for (const pending of asked) void pending?.catch(() => undefined);
    for (const pending of asked) {
        const slot = await pending;
        if (slot) return withBundleSlot(slot);
    }
    return null;
}

/**
 * What the apps this person reaches draw in every screen's header. `appIds` are
 * the apps the frame already resolved for them - installed, and allowed - so
 * this asks nothing of the database.
 */
export function headerSlots(appIds: readonly string[]): AppSlot[] {
    const slots: AppSlot[] = [];
    for (const extension of extensions()) {
        if (!extension.headerSlot || !appIds.includes(extension.id)) continue;
        try {
            const slot = extension.headerSlot();
            if (slot) slots.push(withBundleSlot(slot));
        } catch (caught) {
            console.error(
                `polaris: ${extension.id} could not say what it draws in the header:`,
                caught
            );
        }
    }
    return slots;
}

/**
 * The text translation the apps this person reaches offer, the first one that
 * answers - or null, and every Translate entry in the core screens stays away.
 * Read from the extensions in memory: no query.
 */
export function textTranslator(appIds: readonly string[]): TextTranslationOffer | null {
    for (const extension of extensions()) {
        if (!extension.textTranslation || !appIds.includes(extension.id)) continue;
        try {
            const { device, ...offer } = extension.textTranslation();
            const src = device ? bundleClientUrl(extension.id, device.module) : null;
            return {
                ...offer,
                appId: extension.id,
                ...(device && src
                    ? { device: { module: device.module, name: device.name, src } }
                    : {})
            };
        } catch (caught) {
            console.error(`polaris: ${extension.id} could not say how it translates:`, caught);
        }
    }
    return null;
}

/** Whether any installed app keeps sanctions its servers put on players, which
 *  is whether Account standing has a section for them at all. */
export async function offersGameSanctions(): Promise<boolean> {
    return (await installedWith("gameSanctions")).length > 0;
}

/**
 * The sanctions the installed apps' servers put on the players linked to this
 * account. `incomplete` when an app could not answer, so the page says so
 * instead of reading as a clean record.
 */
export async function gameSanctionsFor(
    userId: string
): Promise<{ sanctions: GameSanction[]; incomplete: boolean }> {
    let incomplete = false;
    const lists = await Promise.all(
        (await installedWith("gameSanctions")).map((extension) =>
            (extension.gameSanctions?.(userId) ?? Promise.resolve([])).catch((caught: unknown) => {
                console.error(`polaris: ${extension.id} could not list game sanctions:`, caught);
                incomplete = true;
                return [] as readonly GameSanction[];
            })
        )
    );
    const sanctions = lists
        .flat()
        .sort(
            (left, right) =>
                Number(right.active) - Number(left.active) || right.at.getTime() - left.at.getTime()
        );
    return { sanctions, incomplete };
}

/* -------------------------------------------------------------------------- */
/* Update timing and badges (refactor/apps-automations-hooks)                  */
/* -------------------------------------------------------------------------- */

/**
 * The installed apps offering a hook, where a failed lookup of what is
 * installed counts the app in: these answers hold an update back from cutting
 * somebody's work, and a lookup that failed is no reason to stop asking.
 */
async function offeringWhileInstalled(hook: keyof AppExtension): Promise<AppExtension[]> {
    const offering = extensions().filter((extension) => extension[hook]);
    const installed = await Promise.all(
        offering.map((extension) => isAppInstalled(extension.id).catch(() => true))
    );
    return offering.filter((_, index) => installed[index]);
}

/**
 * Whether any installed app has people working in it right now (`busyNow`).
 * A failed read rejects, as the reads it replaces did: the caller decides what
 * a failure means.
 */
export async function appsBusyNow(now: Date): Promise<boolean> {
    const answers = await Promise.all(
        (await offeringWhileInstalled("busyNow")).map((extension) => extension.busyNow!(now))
    );
    return answers.some(Boolean);
}

/** The moments people worked in the installed apps since `since` (`activitySamples`). */
export async function appActivitySamples(since: Date, limit: number): Promise<Date[]> {
    const lists = await Promise.all(
        (await offeringWhileInstalled("activitySamples")).map((extension) =>
            extension.activitySamples!(since, limit)
        )
    );
    return lists.flat();
}

/* -------------------------------------------------------------------------- */
/* Profile badges (refactor/apps-automations-shortcuts-badges)                 */
/* -------------------------------------------------------------------------- */

/**
 * The installed apps' badge values for one account (`badgeValues`), merged by
 * badge id. An app whose read fails adds nothing, so its ladders are left as
 * recorded rather than counted as zero; a value that is not a finite number is
 * dropped the same way.
 */
export async function appBadgeValues(userId: string): Promise<Record<string, number>> {
    const offering = extensions().filter((extension) => extension.badgeValues);
    const installed = await Promise.all(
        offering.map((extension) => isAppInstalled(extension.id).catch(() => false))
    );
    const answers = await Promise.all(
        offering
            .filter((_, index) => installed[index])
            .map((extension) =>
                extension.badgeValues!(userId).catch(() => ({}) as Readonly<Record<string, number>>)
            )
    );
    const values: Record<string, number> = {};
    for (const answer of answers)
        for (const [id, value] of Object.entries(answer))
            if (Number.isFinite(value) && !Object.hasOwn(values, id)) values[id] = value;
    return values;
}

/** One installed app's REST routes, under the app's name, for the API reference. */
export interface AppApiRoutes {
    readonly app: string;
    readonly routes: readonly AppApiRoute[];
}

const API_PATH = /^\/api\/([a-z][a-z0-9-]{1,47})\/[A-Za-z0-9/{}._-]{1,200}$/;

/**
 * The REST routes each installed app documents: none of an app that is not
 * installed, and none outside its own `/api/<id>/` or behind a scope that is
 * not one of its own permissions.
 */
export async function appApiRoutes(): Promise<AppApiRoutes[]> {
    const lists = await Promise.all(
        extensions().map(async (extension): Promise<AppApiRoutes | null> => {
            if (!extension.apiRoutes || !(await isAppInstalled(extension.id).catch(() => false)))
                return null;
            const routes = (await extension.apiRoutes().catch(() => [])).filter(
                (route) =>
                    API_PATH.exec(route.path)?.[1] === extension.id &&
                    route.scope.startsWith(`${extension.id}.`)
            );
            return routes.length ? { app: extension.id, routes } : null;
        })
    );
    return lists.filter((entry): entry is AppApiRoutes => entry !== null);
}

/** The weather outside this account's home, from the first app that knows it. */
export async function appOutsideWeather(user: SessionUser): Promise<OutsideWeather | null> {
    for (const extension of await installedWith("outsideWeather")) {
        const weather = await extension.outsideWeather!(user).catch((caught: unknown) => {
            console.error(`polaris: ${extension.id} could not read the weather:`, caught);
            return null;
        });
        if (weather) return weather;
    }
    return null;
}
