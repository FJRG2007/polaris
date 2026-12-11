"use client";

/**
 * The Minecraft server's own dashboard inside Polaris: where to connect, who is
 * playing, the console, moderation and the settings - built from Polaris
 * components, so an installed app looks like part of the product rather than
 * something embedded in it.
 *
 * The overview paints immediately from what the page already knows (its name, its
 * settings, whether it is meant to be running) and fills the live parts in as the
 * server answers, because a server that is still generating a world can take a
 * minute to say anything at all.
 *
 * Each screen is a real path (`.../console`), so reloading while reading the
 * console lands back on the console rather than on the overview. Switching writes
 * the URL through the history API rather than navigating, because the panel holds
 * a live poll of the server: a navigation would tear it down and every screen
 * would open on skeletons it already had the answers for.
 */

import Link from "next/link";
import type { GameKey } from "../../../messages";
import { useGameText, useSchemaText, useTabWords } from "../game-text";
import { GameConsole } from "./game-console";
import { CardBoundary } from "../../components/card-boundary";
import { MinecraftAnnounce } from "./minecraft-announce";
import { MinecraftChatLink } from "./minecraft-chat-link";
import { MinecraftSounds } from "./minecraft-sounds";
import { MinecraftSidebar } from "./minecraft-sidebar";
import { MinecraftXray } from "./minecraft-xray";
import { MinecraftEvents } from "./minecraft-events";
import { MinecraftChallenges } from "./minecraft-challenges";
import type { Permission } from "@polaris/core";
import { MinecraftMods } from "./minecraft-mods";
import { SymbioteRow } from "./symbiote-card";
import { SpigotPluginsCard } from "./minecraft-spigot-plugins";
import { ModpacksCard } from "./minecraft-modpacks";
import { SPIGET_KEY } from "../../lib/minecraft/spiget";
import { isPluginLoader, loaderForType } from "../../lib/minecraft/modrinth";
import type { GameContext } from "./game-context";
import { MinecraftRules } from "./minecraft-rules";
import { MinecraftReset } from "./minecraft-reset";
import { MinecraftWorld } from "./minecraft-world";
import { findMap } from "../../lib/minecraft/maps";
import { MapReleaseNotice } from "./map-release-notice";
import { MinecraftAccess } from "./minecraft-access";
import { MinecraftDomain } from "./minecraft-domain";
import { ServerStorage } from "./server-storage";
import { isConfigCrash, isLoaderCrash } from "../../lib/crash-loop";
import { usePathname, useRouter } from "next/navigation";
import { MinecraftSettings } from "./minecraft-settings";
import { withLiveSince, type PlayerSeen } from "../../lib/games-activity";
import { MinecraftAppearance } from "./minecraft-appearance";
import { MinecraftSeasonal } from "./minecraft-seasonal";
import type { QueuedAction } from "../../lib/minecraft/queue";
import type { ServerPresence } from "../../lib/games-service";
import type { PlayerTimeout } from "../../lib/player-timeout";
import { useGamePresence } from "../../components/use-game-presence";
import { RestartPlanner } from "./restart-planner";
import { MinecraftModeration } from "./minecraft-moderation";
import { MinecraftRanks } from "./minecraft-ranks";
import {
    awaitingPassword,
    LOGIN_IDLE_MS,
    LOGIN_LIVE_MS,
    useLoginState
} from "./minecraft-polaris-login";
import { hasBuildFor } from "../../lib/minecraft/polaris-login";
import { MinecraftJoinPassword } from "./minecraft-join-password";
import { MinecraftSchedule, NO_SCHEDULE } from "./minecraft-schedule";
import { FirewallSection, MinecraftPlayers } from "./minecraft-players";
import type { PlayerSessionEvent } from "../../lib/minecraft/sessions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlayerAccessView } from "../../lib/minecraft/player-access";
import type { RememberedLevel } from "../../lib/minecraft/level-memory";
import { PROJECTS_KEY, SOFTWARE_KEY, VERSION_KEY } from "../../lib/minecraft/join-guard";
import { findBlueprint, hasCrossplay, releaseFor } from "../../lib/minecraft/blueprints";
import {
    pinLoaderAndStartAction,
    resetServerConfigAction,
    saveWorldAction
} from "./minecraft-actions";
import { FolderOpen, Loader2, Save, ShieldAlert, UserPlus } from "lucide-react";
import { Badge, Button, Card, CardBody, cn, ScrollRow, Skeleton } from "@polaris/ui";
import type {
    MinecraftFirewall,
    MinecraftRoster,
    MinecraftStatus
} from "../../lib/minecraft/service";
import { hostUi } from "@polaris/app-host/client";
import { ItemServerProvider } from "./item-slots";
import type { AppHostTypes } from "@polaris/app-host";

const { CopyButton } = hostUi.copyButton;
const { canOpenGameTab, gameTabHref, isGameTab, visibleGameTabs } = hostUi.appAppsInstalledIdTabs;
const { CONSUMPTION_METRICS, MetricsHistory, PLAYER_METRICS } = hostUi.metricsHistory;
const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;
type InstalledAppSetting = AppHostTypes["InstalledAppSetting"];
type GameReachAdvice = AppHostTypes["GameReachAdvice"];

/** Mods are managed on their own screen, so their variables are not repeated as
 *  raw fields on Settings. */
const MODS_GROUP = "Mods";

/** The description has an editor of its own - a preview, a color toolbar and the
 *  centering - so it is not also offered as a raw text field two cards below, where
 *  the two would quietly disagree about what the server is running on. */
const MOTD_KEY = "MOTD";

/** Who may do what, on its own screen: an operator looking for the setting that
 *  keeps griefers out should not have to scroll past the render distance. */
const SECURITY_GROUP = "Security";

/**
 * How long after one read finishes before the next one starts.
 *
 * Unhurried, because the thing that changes by itself is not read here any more.
 * Who is playing arrives on the live stream within a couple of seconds of it
 * happening; what this poll is for - the roster, the machine, whether the port
 * answers from outside - moves slowly, and every one of those reads is a command
 * inside the container.
 */
const POLL_MS = 12000;
/**
 * The same, on the screens that list every player.
 *
 * Their rows carry what the stream does not - the level each of them is on, who
 * has gone AFK, the lists they are in - and somebody watching that table expects
 * it to move while they watch. Every few seconds, and only while the tab is in
 * front of somebody: a hidden one reads nothing until it is looked at again.
 */
const ROSTER_POLL_MS = 5000;
/** How old the last reading kept in this tab may be and still paint the screen
 *  while the first poll is out: players online, the badge, the machine. */
const KEPT_READING_MS = 24 * 3_600_000;

/** What of a reading is kept between visits: only what the card and the overview
 *  draw. The roster and everything a verb acts on come from the page and the poll. */
type KeptReading = Pick<ServerReading, "status" | "reach">;

/** How old a streamed reading may be before the screen stops preferring it to what
 *  the poll last returned. Several times the stream's own cadence, so a frame that
 *  is merely between beats is still trusted, and a connection that has silently
 *  died is not. */
const PRESENCE_STALE_MS = 25000;

interface ServerReading {
    status: MinecraftStatus | null;
    /** What is still in the way of players outside this network, as of the last
     *  poll: the operator forwards the port with this page open, so the answer has
     *  to arrive without a reload. Null until the first poll answers. */
    reach: GameReachAdvice | null;
    roster: MinecraftRoster | null;
    /** When that roster was read, for a server that is no longer answering. Null
     *  while it is, which is what "this is current" looks like - the screen only
     *  says a date when what it is showing is Polaris's note rather than the
     *  server's answer. */
    rosterAsOf: string | null;
    /** When a roster last arrived from a server that was answering. Never drawn;
     *  it is what dates the roster above once the server stops and Polaris has no
     *  note of its own to read - which is what a failed write leaves behind. */
    rosterSeenAt: string | null;
    firewall: MinecraftFirewall | null;
    access: PlayerAccessView | null;
    /** Who arrived and who left, as far back as the log reaches. */
    sessions: readonly PlayerSessionEvent[];
    /** When Polaris last watched each of them, for the rows the log has scrolled
     *  past. Keyed as `seenFor` looks them up. */
    seen: Readonly<Record<string, PlayerSeen>>;
    /** The server's clock when it read them, so the browser's own being out does
     *  not change what a player is reported as doing. */
    now: number;
    /** Bans with an end, and when each one lifts. */
    timeouts: readonly PlayerTimeout[];
    /** What experience level each player who is on right now has reached. Only the
     *  moderation screen asks for it, and only Java can answer. */
    levels: Readonly<Record<string, number>>;
    /** Since when each player on has not moved, turned or fought, by name. */
    idle: Readonly<Record<string, number>>;
    /** The game mode each player on was last read in, by name. */
    modes: Readonly<Record<string, string>>;
    /** The level each player was last seen on, for the rows of players who are
     *  not on right now. */
    lastLevels: Readonly<Record<string, RememberedLevel>>;
    /** Decisions the server could not be told yet. */
    pending: readonly QueuedAction[];
}

export function MinecraftPanel({
    installedAppId,
    applicationId,
    name,
    settings,
    running,
    game,
    held,
    onStatus
}: {
    installedAppId: string;
    applicationId: string | null;
    /** What Polaris calls it, which the appearance panel renames and the MOTD
     *  preview draws above the description. */
    name: string;
    settings: InstalledAppSetting[];
    running: boolean;
    /** The server's address, and what still has to be opened for players outside
     *  this network. */
    game: GameContext | null;
    /** What the viewer holds on this server. Decides which screens are offered;
     *  the route refuses the rest by URL, and each action asks again. */
    held: readonly Permission[];
    /** Told what the server is actually doing, so the page has one answer rather
     *  than a header that reports what Polaris intends and a card beneath it
     *  reporting what the container is up to. */
    onStatus?: (label: string | null, tone?: "danger") => void;
}) {
    const t = useGameText("minecraft");
    const router = useRouter();
    const pathname = usePathname();
    // The screen the URL names. Read from the path rather than held in state, so a
    // reload, a shared link and the browser's back button all agree with the tabs.
    const tab = useMemo(() => {
        const base = `/game-servers/${installedAppId}`;
        const slug = pathname.startsWith(base)
            ? pathname.slice(base.length).replace(/^\//, "")
            : "";
        // A screen this viewer does not hold falls back to the overview rather than
        // rendering empty. The route already refuses it; this is what keeps a
        // history entry from an earlier, wider grant from landing on nothing.
        return isGameTab(slug, "minecraft") && canOpenGameTab(slug, held, "minecraft") ? slug : "";
    }, [pathname, installedAppId, held]);
    const tabs = useMemo(() => visibleGameTabs(held, "minecraft"), [held]);
    const tabWords = useTabWords();
    const openTab = useCallback(
        (slug: string) => {
            if (slug === tab) return;
            window.history.pushState(null, "", gameTabHref(installedAppId, slug));
        },
        [installedAppId, tab]
    );
    // Seeded with what the page already knew, so the list of who may join is on
    // screen before a request goes out. Only what the server itself has to answer -
    // who is playing, the roster, the log - waits on the poll.
    //
    // The roster is Polaris's own note of what the server last said, dated, so
    // the crown and every row's standing paint with the page; the poll replaces
    // it with the server's answer as soon as there is one.
    const readingKey = `minecraft-reading:${installedAppId}`;
    const [reading, setReading] = useState<ServerReading>({
        status: null,
        reach: null,
        roster: game?.rosterMemory?.roster ?? null,
        rosterAsOf: game?.rosterMemory?.at ?? null,
        rosterSeenAt: null,
        firewall: null,
        access: game?.playerAccess ?? null,
        sessions: [],
        seen: {},
        now: Date.now(),
        timeouts: [],
        levels: {},
        idle: {},
        modes: {},
        lastLevels: game?.lastLevels ?? {},
        pending: []
    });
    // And what this tab last read of the server paints the card and the overview
    // while the first poll is out, so the badge and who is online are there at
    // once on a revisit. Only painted: until the poll answers, the header, the
    // console, the players screen and every button act on what they did before
    // anything was kept.
    const [kept, setKept] = useState<KeptReading | null>(null);
    useKeptSnapshot<KeptReading>(readingKey, KEPT_READING_MS, (value) => setKept(value.value));
    useEffect(() => {
        if (reading.status)
            writeSnapshot(readingKey, { status: reading.status, reach: reading.reach });
    }, [readingKey, reading.status, reading.reach]);
    const [error, setError] = useState<string | null>(null);
    /** What Polaris last said it intends the server to do, so the page can re-read
     *  itself when that changes underneath it. */
    const intended = useRef(running);

    // The roster costs three reads inside the container, so it is only gathered
    // for the screen that shows it.
    const wantsRoster = tab === "players" || tab === "security";

    const load = useCallback(async () => {
        try {
            const response = await fetch(
                `/api/apps/installed/${installedAppId}/minecraft${wantsRoster ? "?roster=1" : ""}`,
                { cache: "no-store" }
            );
            const data = (await response.json()) as {
                status?: MinecraftStatus;
                reach?: GameReachAdvice | null;
                roster?: MinecraftRoster;
                rosterAsOf?: string | null;
                firewall?: MinecraftFirewall;
                access?: PlayerAccessView;
                sessions?: PlayerSessionEvent[];
                seen?: Record<string, PlayerSeen>;
                timeouts?: PlayerTimeout[];
                levels?: Record<string, number>;
                idle?: Record<string, number> | null;
                modes?: Record<string, string> | null;
                lastLevels?: Record<string, RememberedLevel>;
                pending?: QueuedAction[];
                now?: string;
                error?: string;
            };
            if (!response.ok || !data.status) {
                setError(data.error ?? t("panel.readFailed"));
                return;
            }
            setError(null);
            setReading((current) =>
                mergeUnchanged(current, {
                    status: data.status ?? null,
                    // Kept when a poll could not work it out, rather than dropped back
                    // to the page's: the warning would flicker on every failed read.
                    reach: data.reach ?? current.reach,
                    // Kept rather than dropped on a screen that did not ask: it is
                    // what the next visit to the players tab paints with.
                    roster: data.roster ?? current.roster,
                    // Taken as it was sent rather than defaulted against what is
                    // held: null is a real answer here - it means the roster above
                    // came from the server just now - and `??` would read it as
                    // "nothing said" and leave yesterday's date under today's
                    // roster.
                    //
                    // A poll that carried no roster at all is the exception, because
                    // what is drawn then is the one kept from the poll before and is
                    // old by definition. Polaris's own note dates it when there is
                    // one; when there is not - the note is written best effort, and
                    // a failed write is silent - this falls back to when this screen
                    // last saw a live one. A stale roster with no date under it is
                    // the whole failure this set out to remove.
                    // A screen that did not ask keeps the roster it holds, dated, so
                    // the players tab paints with it when it is opened.
                    rosterAsOf: !wantsRoster
                        ? (current.rosterAsOf ?? current.rosterSeenAt)
                        : data.roster
                          ? (data.rosterAsOf ?? null)
                          : (data.rosterAsOf ?? current.rosterAsOf ?? current.rosterSeenAt),
                    rosterSeenAt: !wantsRoster
                        ? current.rosterSeenAt
                        : data.roster && !data.rosterAsOf
                          ? (data.now ?? new Date().toISOString())
                          : current.rosterSeenAt,
                    firewall: data.firewall ?? (wantsRoster ? current.firewall : null),
                    // Read on every poll, not only the moderation screen's, because the
                    // overview says whether anybody can join at all.
                    access: data.access ?? current.access,
                    // Checked rather than taken: these two are read by walking them,
                    // and a payload that answered with the wrong shape took the whole
                    // screen down instead of one panel.
                    sessions: Array.isArray(data.sessions)
                        ? data.sessions
                        : wantsRoster
                          ? current.sessions
                          : [],
                    // Kept between polls of the same screen, like the levels beside
                    // it: a read the server was too busy to answer would otherwise
                    // blank the line under every row.
                    seen: data.seen ?? (wantsRoster ? current.seen : {}),
                    timeouts: Array.isArray(data.timeouts)
                        ? data.timeouts
                        : wantsRoster
                          ? current.timeouts
                          : [],
                    pending: Array.isArray(data.pending)
                        ? data.pending
                        : wantsRoster
                          ? current.pending
                          : [],
                    // Kept between polls of the same screen so the column does not
                    // blink empty on a read the server was too busy to answer.
                    levels: data.levels ?? (wantsRoster ? current.levels : {}),
                    idle: data.idle ?? (wantsRoster ? current.idle : {}),
                    modes: data.modes ?? (wantsRoster ? current.modes : {}),
                    lastLevels: data.lastLevels ?? current.lastLevels,
                    now: data.now ? Date.parse(data.now) : current.now
                })
            );
            // The header's Start and Stop, and everything else the page rendered on
            // the server, come from the install row. A poll that finds the server in
            // the other state is that row having gone stale - after a start, a stop,
            // or a schedule that fired while somebody was looking at the screen -
            // and without this the only way back was reloading by hand.
            if (data.status.running !== intended.current) {
                intended.current = data.status.running;
                router.refresh();
            }
        } catch {
            // Transient; the next poll retries.
        }
    }, [installedAppId, wantsRoster, router]);

    // Scheduled from the end of a read rather than on a fixed interval: a read runs
    // a command inside the container, and a slow one would otherwise have polls
    // stacking up behind each other.
    useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let inFlight = false;
        const every = wantsRoster ? ROSTER_POLL_MS : POLL_MS;
        const cycle = async (): Promise<void> => {
            if (timer) clearTimeout(timer);
            timer = undefined;
            // A tab nobody is looking at asks nothing; coming back to it reads at
            // once rather than after a whole interval of stale rows.
            if (!document.hidden && !inFlight) {
                inFlight = true;
                await load();
                inFlight = false;
            }
            if (live && !document.hidden) timer = setTimeout(() => void cycle(), every);
        };
        const onVisible = (): void => {
            if (!document.hidden && live && !inFlight) void cycle();
        };
        void cycle();
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            live = false;
            document.removeEventListener("visibilitychange", onVisible);
            if (timer) clearTimeout(timer);
        };
    }, [load, wantsRoster]);

    // Who is on it, pushed as it changes rather than waited for. The poll above
    // still reports it, but a poll's worth late; whichever of the two is more
    // recent is what the screen shows.
    const presence = useGamePresence([installedAppId]);
    const streamed = presence.servers.get(installedAppId) ?? null;
    const status = useMemo(
        () =>
            withPresence(
                reading.status,
                streamed && Date.now() - presence.at < PRESENCE_STALE_MS ? streamed : null
            ),
        // `reading.now` moves on every poll even when the status does not, and
        // the stream's staleness is only judged here: without it, a stream that
        // died over an unchanged status would be believed for good.
        [reading.status, reading.now, streamed, presence.at]
    );
    // What the card and the overview draw: the poll's reading once there is one,
    // and the kept one until then. Never handed to anything that acts.
    const shownStatus = useMemo(
        () =>
            status ??
            withPresence(
                kept?.status ?? null,
                streamed && Date.now() - presence.at < PRESENCE_STALE_MS ? streamed : null
            ),
        [status, kept, reading.now, streamed, presence.at]
    );
    const shownReach = reading.status ? reading.reach : (kept?.reach ?? null);
    // When each player on began the visit they are on, from the stream as soon as
    // it has it: a reconnect shows under their row within seconds, not a poll late.
    const liveSeen = useMemo(
        () =>
            streamed && Date.now() - presence.at < PRESENCE_STALE_MS
                ? withLiveSince(reading.seen, streamed.players)
                : reading.seen,
        [reading.seen, streamed, presence.at]
    );
    // What the poll knows beats what the page was rendered with: the second is a
    // snapshot from whenever it was opened, and reading them together is how a
    // server that had just been started kept saying it was stopped.
    const isRunning = status?.running ?? running;

    // The shell draws the badge in the header; only this component polls, so it is
    // the one that knows.
    useEffect(() => {
        const state = statusState(status, isRunning);
        onStatus?.(
            state === null ? null : t(STATE_LABEL[state]),
            state === "notRunning" ? "danger" : undefined
        );
    }, [onStatus, status, isRunning, t]);

    // Polaris login, read once for every screen that shows it: the players table
    // carries who has a password, and the overview says when the server runs an
    // older build than this dashboard serves. Read again every few seconds while
    // somebody on the server has no password yet - they are at the prompt to set
    // one, and the row saying so is what the operator is watching - and every
    // half minute otherwise, which also ends that notice once the restarted
    // server checks in.
    const software = settings.find((setting) => setting.key === SOFTWARE_KEY)?.value ?? "";
    const edition = game?.edition ?? status?.edition ?? "java";
    const onlineNames = status?.players.players;
    const login = useLoginState(
        installedAppId,
        game?.login ?? null,
        edition === "java" && hasBuildFor(software),
        (held) => (awaitingPassword(held, onlineNames) ? LOGIN_LIVE_MS : LOGIN_IDLE_MS)
    );
    const loginOn = login.state?.on === true;
    const canManage = held.includes("games.manage");
    const [symbioteInstalled, setSymbioteInstalled] = useState(false);

    /** Settings come from the page, so applying them has to re-render it -
     *  otherwise the form keeps showing the old values as the current ones. */
    const reloadSettings = useCallback(() => {
        router.refresh();
        void load();
    }, [router, load]);

    return (
        // Every reward editor in the panel asks which server, so the item palette
        // can add what this server's mods carry.
        <ItemServerProvider value={installedAppId}>
            <div className="flex flex-col gap-4">
                <ConnectCard
                    status={shownStatus}
                    heard={status !== null}
                    address={status?.address ?? game?.address ?? null}
                    running={isRunning}
                    settings={settings}
                    installedAppId={installedAppId}
                    applicationId={applicationId}
                    reach={shownReach}
                    access={reading.access}
                    canSaveWorld={held.includes("games.moderate")}
                    canManage={canManage}
                    onOpenPlayers={() => openTab("players")}
                    onOpenConsole={() => openTab("console")}
                />

                {/* The jar is fetched when the server boots, so a newer one waits for a
                    restart - and nothing else on the page would say so. */}
                {canManage && isRunning && login.state?.outdated && (
                    <RestartPlanner
                        installedAppId={installedAppId}
                        running={isRunning}
                        changed
                        reason={t("panel.loginUpdateReason")}
                        title={t("panel.polarisLoginHasAnUpdate")}
                        detail={t("panel.loginUpdateDetail")}
                        playersOnline={status?.players.online ?? 0}
                        onRestarted={() => void login.reload()}
                    />
                )}

                {/* A mod put on or taken off the list without a restart - Symbiote,
                    a plugin list, a pack - is installed when the server boots. The
                    same card as the login update, so it reads as the same act. */}
                {canManage && isRunning && game?.modsAwaitRestart && (
                    <RestartPlanner
                        installedAppId={installedAppId}
                        running={isRunning}
                        changed
                        reason={t("panel.modsChangedReason")}
                        title={t("panel.modsWaitForARestart")}
                        detail={t("panel.modsChangedDetail")}
                        playersOnline={status?.players.online ?? 0}
                        onRestarted={reloadSettings}
                    />
                )}

                {error && <p className="text-sm text-danger">{error}</p>}

                {/* The server's screens for a phone, where the rail is a drawer away.
                    From md up the rail beside the page lists the same screens and
                    switches them in place too, so a second row of them here was the
                    same navigation drawn twice. */}
                <ScrollRow
                    as="nav"
                    className="no-scrollbar flex items-center gap-1 border-b border-border/60 text-sm md:hidden"
                >
                    {tabs.map((entry) => (
                        // A real href, so a screen can be middle-clicked, opened in a
                        // new tab and copied; the plain click is taken over to keep the
                        // panel's poll alive across the switch.
                        <a
                            key={entry.slug}
                            href={gameTabHref(installedAppId, entry.slug)}
                            aria-current={tab === entry.slug ? "page" : undefined}
                            onClick={(event) => {
                                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                                event.preventDefault();
                                openTab(entry.slug);
                            }}
                            className={cn(
                                "-mb-px whitespace-nowrap border-b-2 px-3 py-2 transition-colors",
                                tab === entry.slug
                                    ? "border-primary text-foreground"
                                    : "border-transparent text-muted-foreground hover:text-foreground"
                            )}
                        >
                            {tabWords(entry.label)}
                        </a>
                    ))}
                </ScrollRow>

                {tab === "" && (
                    <OverviewTab
                        status={shownStatus}
                        settings={settings}
                        blueprintId={game?.blueprintId ?? null}
                        mapId={game?.mapId ?? null}
                        installedAppId={installedAppId}
                        running={isRunning}
                        canManage={canManage}
                        onSaved={reloadSettings}
                        onOpenPlayers={() => openTab("players")}
                        heard={status !== null}
                    />
                )}
                {tab === "console" && (
                    <GameConsole
                        installedAppId={installedAppId}
                        applicationId={applicationId}
                        running={isRunning}
                        game={status?.edition === "bedrock" ? "bedrock" : "java"}
                        players={[...(status?.players.players ?? [])]}
                    />
                )}
                {tab === "announce" && (
                    <div className="flex flex-col gap-4">
                        <MinecraftAnnounce
                            installedAppId={installedAppId}
                            running={isRunning}
                            edition={status?.edition === "bedrock" ? "bedrock" : "java"}
                            players={[...(status?.players.players ?? [])]}
                        />
                    </div>
                )}
                {tab === "panel" && (
                    <MinecraftSidebar installedAppId={installedAppId} canManage={canManage} />
                )}
                {tab === "sounds" && (
                    <CardBoundary name="Sounds">
                        <MinecraftSounds
                            installedAppId={installedAppId}
                            canManage={canManage}
                            canPlay={held.includes("games.console")}
                            running={isRunning}
                            players={status?.players.players ?? []}
                            edition={
                                (game?.edition ?? status?.edition ?? "java") === "bedrock"
                                    ? "bedrock"
                                    : "java"
                            }
                        />
                    </CardBoundary>
                )}
                {tab === "chat" && <MinecraftChatLink installedAppId={installedAppId} />}
                {tab === "events" && (
                    <CardBoundary name="Events">
                        <MinecraftEvents
                            installedAppId={installedAppId}
                            canManage={held.includes("games.console")}
                        />
                    </CardBoundary>
                )}
                {tab === "challenges" && (
                    <CardBoundary name="Challenges">
                        <MinecraftChallenges
                            installedAppId={installedAppId}
                            canManage={held.includes("games.console")}
                        />
                    </CardBoundary>
                )}
                {tab === "anticheat" &&
                    ((game?.edition ?? status?.edition ?? "java") === "bedrock" ? (
                        <Card>
                            <CardBody className="py-10 text-center text-sm text-muted-foreground">
                                {t("panel.antiCheatReadsWhatThe")}
                            </CardBody>
                        </Card>
                    ) : (
                        <MinecraftXray installedAppId={installedAppId} canManage={canManage} />
                    ))}
                {tab === "moderation" && (
                    <CardBoundary name="Moderation">
                        <MinecraftModeration
                            installedAppId={installedAppId}
                            canManage={canManage}
                            running={isRunning}
                            playersOnline={status?.players.online ?? 0}
                        />
                    </CardBoundary>
                )}
                {tab === "ranks" && (
                    <CardBoundary name="Ranks">
                        <MinecraftRanks installedAppId={installedAppId} />
                    </CardBoundary>
                )}
                {tab === "players" && (
                    <MinecraftPlayers
                        installedAppId={installedAppId}
                        status={status}
                        roster={reading.roster}
                        rosterAsOf={reading.rosterAsOf}
                        access={reading.access}
                        sessions={reading.sessions}
                        seen={liveSeen}
                        now={reading.now}
                        timeouts={reading.timeouts}
                        levels={reading.levels}
                        idle={reading.idle}
                        modes={reading.modes}
                        lastLevels={reading.lastLevels}
                        pending={reading.pending}
                        passwords={loginOn ? (login.state?.players ?? []) : null}
                        canResetPasswords={canManage}
                        canManage={canManage}
                        canModerate={held.includes("games.moderate")}
                        onPasswordsChanged={() => void login.reload()}
                        onChanged={() => void load()}
                    />
                )}
                {tab === "world" && <MinecraftWorld installedAppId={installedAppId} name={name} />}
                {tab === "rules" && (
                    <MinecraftRules
                        installedAppId={installedAppId}
                        canManage={held.includes("games.manage")}
                    />
                )}
                {tab === "access" && <MinecraftAccess installedAppId={installedAppId} />}
                {tab === "usage" &&
                    (applicationId ? (
                        // The same history Deploy draws for any service, because a game
                        // server is one: it is already sampled and already stored, and a
                        // second copy of it under another name would be a second thing
                        // to keep true.
                        <div className="space-y-4">
                            {/* Above the machine's numbers, because it is the one
                                somebody opens this tab for: what the server cost is
                                only interesting next to how many people it carried. */}
                            <MetricsHistory
                                endpoint={`/api/apps/installed/${installedAppId}/game/players`}
                                metrics={PLAYER_METRICS}
                            />
                            <MetricsHistory
                                endpoint={`/api/deploy/apps/${applicationId}/metrics/history`}
                                live={`/api/deploy/apps/${applicationId}/metrics/stream`}
                                metrics={CONSUMPTION_METRICS}
                            />
                        </div>
                    ) : (
                        <Card>
                            <CardBody className="py-10 text-center text-sm text-muted-foreground">
                                {t("panel.usageIsMeasuredOnceThe")}
                            </CardBody>
                        </Card>
                    ))}

                {tab === "mods" && (
                    <div className="flex flex-col gap-4">
                        <MinecraftMods
                            installedAppId={installedAppId}
                            applicationId={applicationId}
                            settings={settings}
                            playersOnline={status?.players.online ?? 0}
                            clientMods={game?.clientMods ?? []}
                            packCommands={game?.packCommands ?? null}
                            polarisMods={
                                edition === "java" ? (
                                    <SymbioteRow
                                        installedAppId={installedAppId}
                                        canManage={canManage}
                                        onInstalled={setSymbioteInstalled}
                                        onChanged={reloadSettings}
                                    />
                                ) : null
                            }
                            polarisModsInstalled={edition === "java" && symbioteInstalled}
                            onSaved={reloadSettings}
                        />
                        {/* A second catalog rather than a second source in the one
                            above: SpigotMC publishes a page and a claim about which
                            releases were tested, where Modrinth publishes builds, and
                            only one of the two can be checked before installing. Not
                            shown on a modded server, where every one of these is a jar
                            the server cannot read. */}
                        {/* A pack is the server rather than an addition to it, so it
                            is offered to any Java server and warns about what it
                            replaces before it replaces anything. */}
                        {edition === "java" && (
                            <ModpacksCard
                                installedAppId={installedAppId}
                                modpack={
                                    settings.find((entry) => entry.key === "MODRINTH_MODPACK")
                                        ?.value ?? ""
                                }
                                serverPack={
                                    settings.find((entry) => entry.key === "GENERIC_PACK")
                                        ?.value ?? ""
                                }
                                onSaved={reloadSettings}
                            />
                        )}
                        {isPluginLoader(loaderForType(software) ?? "") && (
                            <SpigotPluginsCard
                                installedAppId={installedAppId}
                                value={
                                    settings.find((entry) => entry.key === SPIGET_KEY)?.value ?? ""
                                }
                                onSaved={reloadSettings}
                            />
                        )}
                    </div>
                )}
                {tab === "security" && (
                    <div className="flex flex-col gap-4">
                        <MinecraftSettings
                            installedAppId={installedAppId}
                            settings={settings.filter(
                                (setting) => setting.group === SECURITY_GROUP
                            )}
                            playersOnline={status?.players.online ?? 0}
                            running={isRunning}
                            onSaved={reloadSettings}
                        />
                        {/* Beside the authentication switch rather than on the Mods
                            screen: it is the answer to what that switch gives up, and
                            nobody looking for it would think to search a marketplace. */}
                        <MinecraftJoinPassword
                            installedAppId={installedAppId}
                            edition={game?.edition ?? status?.edition ?? "java"}
                            projects={
                                settings.find((setting) => setting.key === PROJECTS_KEY)?.value ??
                                ""
                            }
                            software={
                                settings.find((setting) => setting.key === SOFTWARE_KEY)?.value ??
                                ""
                            }
                            version={
                                settings.find((setting) => setting.key === VERSION_KEY)?.value ?? ""
                            }
                            playersOnline={status?.players.online ?? 0}
                            login={login}
                            onOpenPlayers={() => openTab("players")}
                            onSaved={reloadSettings}
                        />
                        {/* The firewall guards HTTP and a game server is not HTTP, so
                            its addresses only mean anything here once they are on the
                            server's own ban list. That is a security question, and it
                            used to sit at the bottom of the players table. */}
                        <FirewallSection
                            installedAppId={installedAppId}
                            firewall={reading.firewall}
                            onError={setError}
                            onChanged={() => void load()}
                        />
                    </div>
                )}

                {tab === "schedule" && (
                    <CardBoundary name="Schedule">
                        <MinecraftSchedule
                            runs={game?.routineRuns ?? null}
                            installedAppId={installedAppId}
                            state={game?.scheduleState ?? null}
                            routed={game?.routed ?? false}
                            canRoute={game?.canRoute ?? false}
                            wakeOnJoin={game?.wakeOnJoin ?? true}
                            schedule={game?.schedule ?? NO_SCHEDULE}
                        />
                    </CardBoundary>
                )}
                {tab === "settings" && (
                    <div className="flex flex-col gap-4">
                        <CardBoundary name="Appearance">
                            <MinecraftAppearance
                                installedAppId={installedAppId}
                                name={name}
                                motd={
                                    settings.find((setting) => setting.key === MOTD_KEY)?.value ??
                                    ""
                                }
                                iconSetAt={game?.iconSetAt ?? null}
                                playersOnline={status?.players.online ?? 0}
                                onSaved={reloadSettings}
                            />
                        </CardBoundary>
                        <CardBoundary name="Domain">
                            <MinecraftDomain
                                installedAppId={installedAppId}
                                hostname={game?.hostname ?? null}
                                suffix={game?.suffix ?? null}
                                address={status?.address ?? game?.address ?? null}
                                routed={game?.routed ?? false}
                                canRoute={game?.canRoute ?? false}
                            />
                        </CardBoundary>
                        {edition === "java" && (
                            <CardBoundary name="Seasonal">
                                <MinecraftSeasonal
                                    installedAppId={installedAppId}
                                    canManage={held.includes("games.manage")}
                                />
                            </CardBoundary>
                        )}
                        <CardBoundary name="Settings">
                            <MinecraftSettings
                                installedAppId={installedAppId}
                                settings={settings.filter(
                                    (setting) =>
                                        setting.group !== MODS_GROUP &&
                                        setting.group !== SECURITY_GROUP &&
                                        setting.key !== MOTD_KEY
                                )}
                                playersOnline={status?.players.online ?? 0}
                                running={isRunning}
                                withMemory
                                javaRelease={edition === "java"}
                                onSaved={reloadSettings}
                            />
                        </CardBoundary>
                        <CardBoundary name="Reset">
                            <MinecraftReset
                                installedAppId={installedAppId}
                                edition={game?.edition ?? "java"}
                                blueprintId={game?.blueprintId ?? null}
                                mapId={game?.mapId ?? null}
                                crossplay={hasCrossplay(
                                    settings.find((setting) => setting.key === PROJECTS_KEY)?.value
                                )}
                                playersOnline={status?.players.online ?? 0}
                                onDone={reloadSettings}
                            />
                        </CardBoundary>
                        <CardBoundary name="Storage">
                            <ServerStorage
                                installedAppId={installedAppId}
                                canManage={held.includes("games.manage")}
                            />
                        </CardBoundary>
                    </div>
                )}
            </div>
        </ItemServerProvider>
    );
}

/** The address players type into their client - the first thing anyone opening
 *  this page came for - plus what the server is doing right now. */
function ConnectCard({
    status,
    heard,
    address,
    running,
    settings,
    installedAppId,
    applicationId,
    reach,
    access,
    canSaveWorld,
    canManage,
    onOpenPlayers,
    onOpenConsole
}: {
    /** The poll's reading, or the one kept from an earlier visit until it answers. */
    status: MinecraftStatus | null;
    /** Whether the poll has answered on this visit. A kept reading only paints:
     *  nothing on the card acts on it. */
    heard: boolean;
    /** What players type. Known from Polaris's own records before the server is
     *  asked anything, so it paints with the page. */
    address: string | null;
    running: boolean;
    settings: InstalledAppSetting[];
    installedAppId: string;
    applicationId: string | null;
    reach: GameReachAdvice | null;
    /** Who may connect. Null until the first poll answers. */
    access: PlayerAccessView | null;
    /** Flushing the world writes to it, so it is the moderator grant rather than
     *  something every reader is offered. */
    canSaveWorld: boolean;
    /** Starting the server and changing what it runs is the manager grant, so the
     *  fixes on the crash banner are only offered to somebody who holds it. */
    canManage: boolean;
    onOpenPlayers: () => void;
    onOpenConsole: () => void;
}) {
    const schemaText = useSchemaText();
    const t = useGameText("minecraft");
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState<string | null>(null);
    const [fixing, setFixing] = useState(false);
    const [fixed, setFixed] = useState<string | null>(null);
    const software = settings.find((setting) => setting.key === SOFTWARE_KEY);
    const version = settings.find((setting) => setting.key === "VERSION");
    const softwareLabel =
        software?.options?.find((option) => option.value === software.value)?.label ??
        software?.value;

    /**
     * Move the settings the server cannot read out of the way, and start it.
     *
     * The whole of the fix for this one crash: there is nothing to repair in the
     * game, only a folder written by a release this server no longer runs, and it
     * writes its own again on the next boot. Nothing is deleted.
     */
    async function resetConfig(): Promise<void> {
        setFixing(true);
        setFixed(null);
        const result = await resetServerConfigAction(installedAppId);
        setFixing(false);
        setFixed(
            result.error ?? (result.moved ? t("panel.settingsMoved") : t("panel.nothingToMove"))
        );
    }

    /**
     * Hold the loader at the version on disk and start the server.
     *
     * The fix for a server that could not download its own loader: the one it
     * already installed runs, and nothing is asked of the repository that failed.
     */
    async function pinAndStart(): Promise<void> {
        setFixing(true);
        setFixed(null);
        const result = await pinLoaderAndStartAction(installedAppId);
        setFixing(false);
        setFixed(
            result.error ??
                t("panel.loaderPinned", {
                    loader: result.loader ?? "",
                    version: result.version ?? ""
                })
        );
    }

    async function saveWorld(): Promise<void> {
        setSaving(true);
        const result = await saveWorldAction(installedAppId);
        setSaving(false);
        setSaved(result.error ?? t("panel.worldSaved"));
    }

    return (
        <Card>
            <CardBody className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                        {t("panel.serverAddress")}
                    </span>
                    {address ? (
                        <div className="flex items-center gap-2">
                            <code className="truncate font-mono text-lg" title={address}>
                                {address}
                            </code>
                            <CopyButton value={address} label={t("panel.copyTheServerAddress")} />
                        </div>
                    ) : !heard ? (
                        <Skeleton className="h-7 w-48" />
                    ) : (
                        <span className="text-sm text-muted-foreground">
                            {t("panel.notPublishedYetTheAddress")}
                        </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                        {[softwareLabel, version?.value].filter(Boolean).join(" - ")}
                    </span>
                </div>

                <div className="flex items-center gap-3">
                    <StatusBadge status={status} running={running} />
                    {applicationId && (
                        // The world, the configs and the plugin folders, in the same
                        // explorer every other file in Polaris is browsed from.
                        <Link href={`/drive?c=container:${applicationId}&p=/data`}>
                            <Button
                                size="sm"
                                variant="secondary"
                                title={t("panel.browseThisServerSFiles")}
                            >
                                <FolderOpen className="size-4" /> {t("panel.files")}
                            </Button>
                        </Link>
                    )}
                    {canSaveWorld && (
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void saveWorld()}
                            disabled={saving || !heard || !(status?.answering ?? false)}
                            title={t("panel.writeTheWorldToDisk")}
                        >
                            {saving ? (
                                <Loader2 className="size-4 animate-spin" />
                            ) : (
                                <Save className="size-4" />
                            )}
                            {t("panel.saveWorld")}
                        </Button>
                    )}
                </div>
                {saved && <p className="w-full text-xs text-muted-foreground">{saved}</p>}

                {/* The state that used to be invisible. A server that cannot start
                    restarts forever and reports "starting" the whole time, which
                    is the same word a server three minutes into its first boot
                    reports - so this is above everything else on the card, because
                    nothing else on it is true while this is. */}
                {heard && status?.crashLoop && (
                    <div className="flex w-full items-start gap-2 rounded-md border border-danger-edge bg-danger-soft px-3 py-2">
                        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" />
                        <div className="flex flex-col items-start gap-1 text-xs">
                            <p className="font-medium text-foreground">
                                {t("panel.thisServerKeepsFailingTo")}
                            </p>
                            <p className="text-muted-foreground">
                                {t("panel.crashLoopDetail", { count: status.crashLoop.restarts })}
                            </p>
                            {status.crashLoop.cause && (
                                <p className="font-mono text-muted-foreground">
                                    {status.crashLoop.cause}
                                </p>
                            )}
                            {status.crashLoop.advice && (
                                <p className="text-muted-foreground">
                                    {schemaText(status.crashLoop.advice)}
                                </p>
                            )}
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                {/* Only offered for the crash where it is the
                                    answer. On any other one it would be a button
                                    that throws away settings and changes nothing. */}
                                {canManage && isConfigCrash(status.crashLoop.cause) && (
                                    <button
                                        type="button"
                                        onClick={() => void resetConfig()}
                                        disabled={fixing}
                                        className="inline-flex items-center gap-1 text-primary hover:underline disabled:opacity-60"
                                    >
                                        {fixing && <Loader2 className="size-3 animate-spin" />}
                                        {t("panel.resetTheSettingsAndStart")}
                                    </button>
                                )}
                                {/* The same for a server that could not download its
                                    loader: what it installed runs, offline. */}
                                {canManage && isLoaderCrash(status.crashLoop.cause) && (
                                    <button
                                        type="button"
                                        onClick={() => void pinAndStart()}
                                        disabled={fixing}
                                        className="inline-flex items-center gap-1 text-primary hover:underline disabled:opacity-60"
                                    >
                                        {fixing && <Loader2 className="size-3 animate-spin" />}
                                        {t("panel.pinAndStart")}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={onOpenConsole}
                                    className="text-primary hover:underline"
                                >
                                    {t("panel.readTheConsole")}
                                </button>
                            </div>
                            {fixed && <p className="text-muted-foreground">{fixed}</p>}
                        </div>
                    </div>
                )}

                {/* An address nobody is allowed to use is not an address. Both
                    images boot with their list enforced and empty, so this is the
                    state a brand-new server is in, and the operator standing here
                    with the address copied is exactly who has to be told. */}
                {access !== null && access.rules.length === 0 && (
                    <div className="flex w-full items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2">
                        <UserPlus className="mt-0.5 size-4 shrink-0 text-warning" />
                        <div className="flex flex-col items-start gap-1 text-xs">
                            <p className="font-medium text-foreground">
                                {t("panel.nobodyCanJoinYet")}
                            </p>
                            <p className="text-muted-foreground">
                                {access.edition === "bedrock"
                                    ? t("panel.closedBedrock")
                                    : t("panel.closedJava")}
                            </p>
                            <button
                                type="button"
                                onClick={onOpenPlayers}
                                className="text-primary hover:underline"
                            >
                                {t("panel.addYourselfInPlayers")}
                            </button>
                        </div>
                    </div>
                )}

                {/* The address is only an address if packets can get to it. A game
                    port rides on nothing the domain setup opened, so this is where
                    an operator finds out - not from a friend timing out. */}
                {reach && !reach.ok && reach.actionable && (
                    <div className="flex w-full items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2">
                        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                        <div className="flex flex-col gap-1 text-xs">
                            <p className="font-medium text-foreground">{reach.title}</p>
                            <p className="text-muted-foreground">{reach.detail}</p>
                            {reach.steps.length > 0 && (
                                <ul className="ms-4 list-disc text-muted-foreground">
                                    {reach.steps.map((step) => (
                                        <li key={step}>{step}</li>
                                    ))}
                                </ul>
                            )}
                            {heard && reach.forward && (
                                <Link
                                    href="/admin/apps/game-servers/settings#game-ports"
                                    className="w-fit text-primary hover:underline"
                                >
                                    {t("panel.openTheRouterWalkthrough")}
                                </Link>
                            )}
                        </div>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}

/**
 * The reading the screen shows: what the poll last returned, with the streamed
 * presence laid over it.
 *
 * A frame carries who is on and nothing else - not the roster, not what the
 * machine is costing - so it is laid over the fuller reading rather than replacing
 * it. Before the first poll has answered there is nothing to lay it over: unlike
 * ARK, a Minecraft reading names which edition it is, and that is not something to
 * guess at from a frame.
 */
function withPresence(
    status: MinecraftStatus | null,
    presence: ServerPresence | null
): MinecraftStatus | null {
    if (!status || !presence) return status;
    return {
        ...status,
        answering: presence.answering,
        containerRunning: presence.containerRunning,
        message: presence.message,
        crashLoop: presence.crashLoop,
        players: {
            online: presence.online,
            max: presence.max || status.players.max,
            players: presence.players.map((player) => player.name)
        }
    };
}

/**
 * What the server is doing, in one word.
 *
 * "Meant to be running" and "running" are different things, and the page used to
 * show both without saying which was which: the header read Running off the
 * desired state while the card under it read Starting off a container that had
 * been dead for an hour. One function decides now, and the header is told.
 */
type ServerState = "crashLoop" | "stopped" | "notRunning" | "online" | "starting";

/** Each state in one word, for the page header. */
const STATE_LABEL: Readonly<Record<ServerState, GameKey<"minecraft">>> = {
    crashLoop: "panel.crashLoop",
    stopped: "panel.stopped",
    notRunning: "panel.notRunning",
    online: "panel.online",
    starting: "panel.starting"
};

function statusState(status: MinecraftStatus | null, running: boolean): ServerState | null {
    if (status === null) return null;
    // Before either of the two states below, both of which a looping container is
    // momentarily entitled to and neither of which is the useful one.
    if (status.crashLoop) return "crashLoop";
    if (!running || !status.running) return "stopped";
    if (status.containerRunning === false) return "notRunning";
    return status.answering ? "online" : "starting";
}

function StatusBadge({ status, running }: { status: MinecraftStatus | null; running: boolean }) {
    const t = useGameText("minecraft");
    const state = statusState(status, running);
    if (state === null) return <Skeleton className="h-6 w-20" />;
    if (state === "crashLoop") return <Badge variant="danger">{t("panel.crashLoop")}</Badge>;
    if (state === "notRunning") return <Badge variant="danger">{t("panel.notRunning")}</Badge>;
    if (state === "starting")
        return <Badge className="border-warning-edge text-warning">{t("panel.starting")}</Badge>;
    if (state === "stopped") return <Badge>{t("panel.stopped")}</Badge>;
    return (
        <Badge className="border-success-edge text-success">
            {t("panel.playersOnline", {
                online: status?.players.online ?? 0,
                max: status?.players.max ?? 0
            })}
        </Badge>
    );
}

/** Bytes as an operator reads them, which is the nearest whole unit. */
function formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function OverviewTab({
    status,
    settings,
    blueprintId,
    mapId,
    installedAppId,
    running,
    canManage,
    onSaved,
    onOpenPlayers,
    heard
}: {
    status: MinecraftStatus | null;
    settings: InstalledAppSetting[];
    /** What it was built from, so the screen can say what that game still needs. */
    blueprintId: string | null;
    /** The map it is standing on, which is somebody's work and is credited. */
    mapId: string | null;
    installedAppId: string;
    running: boolean;
    /** Whether this person may change the server's settings. */
    canManage: boolean;
    onSaved: () => void;
    onOpenPlayers: () => void;
    /** Whether the poll has answered on this visit: a kept reading only paints. */
    heard: boolean;
}) {
    const schemaText = useSchemaText();
    const t = useGameText("minecraft");
    const shown = useMemo(
        () =>
            settings.filter((setting) =>
                ["DIFFICULTY", "MODE", "MAX_PLAYERS", "MEMORY", "MOTD"].includes(setting.key)
            ),
        [settings]
    );
    const blueprint = findBlueprint(blueprintId ?? "");
    const map = findMap(mapId ?? "");
    const pinned = releaseFor(blueprint, map);
    // A map is the game on the servers that have one, so the blueprint's note
    // about the plugin it replaced would be describing something that is not here.
    const note = map
        ? {
              title: map.name,
              text: schemaText(map.setup) ?? "",
              docs: map.source,
              docsLabel: t("panel.mapSource")
          }
        : blueprint?.setup
          ? {
                title: t("panel.setupLeft", { name: schemaText(blueprint.name) ?? "" }),
                text: schemaText(blueprint.setup) ?? "",
                // A modded game is one a vanilla client cannot join, so what the
                // players install is the link this note leads with.
                docs: blueprint.clientPack?.url ?? blueprint.docs,
                docsLabel: blueprint.clientPack
                    ? t("panel.clientPack", { name: blueprint.clientPack.name })
                    : t("panel.pluginDocs")
            }
          : null;

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* The honest half of a blueprint. Polaris installs the plugin and
                shapes the world for it; a minigame with no map of its own is still
                a lobby until somebody makes one, and a server that looks like an
                empty world with no explanation reads as a broken install rather
                than as the next step. Full width, because it is the answer to the
                question anybody who just created this is about to ask. */}
            {pinned && (
                <MapReleaseNotice
                    installedAppId={installedAppId}
                    mapName={map?.name ?? schemaText(blueprint?.name) ?? ""}
                    pinned={pinned}
                    current={settings.find((setting) => setting.key === VERSION_KEY)?.value ?? ""}
                    running={running}
                    canManage={canManage}
                    onSaved={onSaved}
                />
            )}
            {note && (note.text || map) && (
                <Card className="lg:col-span-2">
                    <CardBody className="flex flex-col gap-2">
                        <p className="text-sm font-medium">{note.title}</p>
                        {map && (
                            <p className="text-sm text-muted-foreground">
                                {t("panel.mapBuiltBy", {
                                    author: map.author,
                                    version: map.minecraft.version
                                })}
                            </p>
                        )}
                        {note.text && <p className="text-sm text-muted-foreground">{note.text}</p>}
                        {note.docs && (
                            <a
                                href={note.docs}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="self-start text-sm text-primary underline-offset-2 hover:underline"
                            >
                                {note.docsLabel}
                            </a>
                        )}
                    </CardBody>
                </Card>
            )}
            <Card>
                <CardBody className="flex flex-col gap-3">
                    <p className="text-sm font-medium">{t("panel.playingNow")}</p>
                    {status === null ? (
                        <Skeleton className="h-8 w-full" />
                    ) : !status.answering ? (
                        <p className="text-sm text-muted-foreground">
                            {schemaText(status.message) ?? t("panel.theServerIsNotAnswering")}
                        </p>
                    ) : status.players.players.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("panel.nobodyIsPlayingRightNow")}
                        </p>
                    ) : (
                        <div className="flex flex-wrap gap-1">
                            {status.players.players.map((player) => (
                                <button
                                    key={player}
                                    type="button"
                                    disabled={!heard}
                                    onClick={onOpenPlayers}
                                    title={t("panel.manageNamed", { name: player })}
                                    className="rounded-md border border-border px-2 py-1 text-sm transition-colors hover:border-primary/50"
                                >
                                    {player}
                                </button>
                            ))}
                        </div>
                    )}
                </CardBody>
            </Card>

            <Card>
                <CardBody className="flex flex-col gap-2">
                    <p className="text-sm font-medium">{t("panel.machine")}</p>
                    {status === null ? (
                        <Skeleton className="h-10 w-full" />
                    ) : status.cpuPercent === null && status.memUsedBytes === null ? (
                        <p className="text-sm text-muted-foreground">
                            {t("panel.usageIsMeasuredOnServers")}
                        </p>
                    ) : (
                        <dl className="flex flex-col gap-1 text-sm">
                            <div className="flex items-baseline justify-between gap-3">
                                <dt className="text-muted-foreground">{t("panel.processor")}</dt>
                                <dd>
                                    {status.cpuPercent === null
                                        ? "-"
                                        : `${status.cpuPercent.toFixed(1)}%`}
                                </dd>
                            </div>
                            <div className="flex items-baseline justify-between gap-3">
                                <dt className="text-muted-foreground">{t("panel.memory")}</dt>
                                <dd>
                                    {status.memUsedBytes === null
                                        ? "-"
                                        : `${formatBytes(status.memUsedBytes)}${status.memTotalBytes ? ` of ${formatBytes(status.memTotalBytes)}` : ""}`}
                                </dd>
                            </div>
                        </dl>
                    )}
                </CardBody>
            </Card>

            <Card>
                <CardBody className="flex flex-col gap-2">
                    <p className="text-sm font-medium">{t("panel.world")}</p>
                    <dl className="flex flex-col gap-1 text-sm">
                        {shown.map((setting) => {
                            // A description is the long one here, and clipping it
                            // with nothing carrying the rest hides exactly what an
                            // operator opened the overview to read.
                            const value =
                                setting.options?.find((option) => option.value === setting.value)
                                    ?.label ??
                                setting.value ??
                                "-";
                            return (
                                <div
                                    key={setting.key}
                                    className="flex items-baseline justify-between gap-3"
                                >
                                    <dt className="text-muted-foreground">{setting.label}</dt>
                                    <dd className="truncate text-end" title={value}>
                                        {value}
                                    </dd>
                                </div>
                            );
                        })}
                    </dl>
                </CardBody>
            </Card>
        </div>
    );
}
