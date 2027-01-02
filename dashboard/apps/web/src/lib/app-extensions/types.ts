/**
 * What core may ask of an installable app.
 *
 * Core never imports an app's modules. Everything it needs from one - a job to
 * run, a backup source, a panel to draw, the ports a router must forward - it
 * asks the app extension registry, and an app that is not there answers
 * nothing. That is what lets an app's code be absent from a server that has not
 * installed it (docs/installable-apps-plan.md).
 *
 * Every hook is optional: an app implements the ones it has something to say
 * about. Everything here is a type, so this module is shared by core and apps.
 */

import type { SessionUser } from "@/lib/session";
import type { GamePlayerJoinFrom } from "@/lib/chat/game-server-card";
import type { ServerNode as AutomationServerNode } from "@/lib/automations/types";
import type { McpTool } from "@/lib/mcp/protocol";
import type { AppDeckAction } from "@/lib/deck/types";
import type { McpSearchHit, McpSearchProvider } from "@/lib/mcp/search";
import type { BusyEvent, Locale, PendingAppLink, Permission } from "@polaris/core";
import type { OwnTv } from "@polaris/core/tv-compat";
import type { BackupSource } from "@/lib/backups/sources/types";
import type { GamePortRow, GamePortsPage, GamePortsReading } from "@/lib/apps/port-advice";
import type { GamePortsQuery } from "@/lib/apps/game-ports-query";
import type { FramePlayer } from "@/lib/chat/call-activity";

/** A scheduled job an app runs. Keyed like core's own; the key names the lease. */
export interface AppJob {
    readonly key: string;
    readonly everyMs: number;
    readonly leaseMs: number | null;
    readonly run: () => Promise<unknown>;
    /** See `ScheduledJob.timeoutMs`. */
    readonly timeoutMs?: number;
    /** See `ScheduledJob.heavy`. */
    readonly heavy?: boolean;
}

/**
 * Something an app draws inside a core screen.
 *
 * Built on the server, where the app reads what it needs, and drawn on the
 * client by the app's own component, looked up by `app` and `kind`. `props` is
 * whatever that component takes; core only carries it.
 */
export interface AppSlot {
    readonly app: string;
    readonly kind: string;
    readonly props: unknown;
    /** Where the component that draws it is, when the app came as a bundle. */
    readonly bundle?: { readonly src: string; readonly name: string };
}

/** One game server, as the overview card needs it. */
export interface GameServerSummary {
    readonly id: string;
    readonly name: string;
    readonly game: string | null;
    readonly catalogName: string;
    readonly serverName: string | null;
    readonly running: boolean;
    readonly slots: number | null;
    /** Who was on it at the last reading, when that reading is recent; null when
     *  nobody could tell. Absent from an app that does not read it. */
    readonly online?: number | null;
}

/** What a chat card says about one game server: how to reach it and with what. */
export interface GameServerCardFacts {
    readonly id: string;
    readonly name: string;
    /** The game it plays (`minecraft`, `fivem`...), or null when none claims it. */
    readonly game: string | null;
    /** java | bedrock for Minecraft, null for the games with one edition. */
    readonly edition: string | null;
    /** What a player types to connect, or null while there is none yet. */
    readonly address: string | null;
    /** The release a client has to match, for the games where that matters. */
    readonly release: string | null;
    readonly running: boolean;
}

/** One event coming up, as the Overview card lists it. */
export interface UpcomingEvent {
    readonly id: string;
    readonly title: string;
    /** ISO instant; for an all-day event, midnight UTC of its date. */
    readonly start: string;
    readonly allDay: boolean;
    readonly color: string;
    readonly href: string;
}

/** The install a panel is drawn for. */
export interface ExtensionInstall {
    readonly id: string;
    readonly catalogId: string;
    readonly applicationId: string | null;
    readonly ownerId: string;
}

/** One run an app's own engine ran before its automation moved. */
export interface LegacyRunRow {
    readonly id: string;
    /** A run status (`core.RUN_STATUSES`); anything else reads as failed. */
    readonly status: string;
    readonly startedAt: string;
    readonly finishedAt: string | null;
}

/** The app side of the central automations list filtered to one app. */
export interface AppAutomationsFilter {
    /** The app's name, in the reader's language. */
    readonly name: string;
    /** The name of the thing `ref` names; null when the filter names none, or
     *  when it names one this viewer cannot see. */
    readonly refName: string | null;
    /** Drawn in the list's toolbar: the app's own ways to start one. */
    readonly actions: AppSlot | null;
    /** Drawn under the list: what the app still keeps of its own. */
    readonly after: AppSlot | null;
}

/**
 * Whose connections a hub is listing: the reader's own, or one organization's.
 * `canManage` is the organization's own answer (`lib/connections/org-scope`);
 * an app may narrow it further with its own rules, never widen it.
 */
export type ConnectionsScope =
    | { readonly kind: "personal" }
    | {
          readonly kind: "org";
          readonly orgId: string;
          readonly orgSlug: string;
          readonly orgName: string;
          readonly canManage: boolean;
      };

/** Who is reading a connections hub, and the screen it was opened from. */
export interface ConnectionsViewer {
    readonly userId: string;
    readonly scope: ConnectionsScope;
    /** A same-origin path already checked by the hub, or null. */
    readonly returnTo: string | null;
}

/** A game people in a call can play together, named in the reader's language. */
export interface CallActivityGame {
    readonly id: string;
    readonly name: string;
    /** The game's page, same origin, framed inside the call. */
    readonly src: string;
    /** Rooms people open from the game's own page to play it together, and
     *  how many may sit in one. Absent for a game played together only in a
     *  call. */
    readonly rooms?: { readonly maxPlayers: number };
    /** One line on what it is, for the picker's card. */
    readonly summary?: string;
    /** A party game: played as one match the whole call sits in, through
     *  `callPartySeat`, rather than as a page in a frame. */
    readonly party?: boolean;
}

/** The reader's seat in the match a call plays a party game in, or why there is none. */
export type CallPartySeat =
    | { readonly code: string; readonly token: string }
    | { readonly refused: "full" | "busy" };

/** A call game as a call offers it: with the slot that draws it. */
export interface CallActivityOffer extends CallActivityGame {
    /** Kind `call-activity`, props `{ gameId }`, drawn with a `CallActivityHost`. */
    readonly slot: AppSlot;
    /** Kind `game-cover`, props `{ gameId }`: its cover, for the picker. */
    readonly cover: AppSlot;
}

/** The match of a game played with others. */
export interface MatchPick {
    /** Whether the reader is the one who picks (the first player). */
    readonly lead: boolean;
    readonly mode?: string;
    readonly difficulty?: string;
}

/** What a call hands the game it draws in its `call-activity` slot. */
export interface CallActivityHost {
    /** The reader, as the other players see them. */
    readonly self: { readonly id: string; readonly name: string };
    /** Called with every list of the other players and where they are, the
     *  first one soon after subscribing; returns how to stop. */
    readonly onPlayers: (listener: (players: readonly FramePlayer[]) => void) => () => void;
    /** Where the reader is, as the game's frame said it (`polaris-game:state`).
     *  Checked by the call before it is passed on. */
    readonly onState: (state: unknown) => void;
    /** Who picks the match and what they picked, again whenever either changes;
     *  returns how to stop. Absent on a host older than this. */
    readonly onMatch?: (listener: (match: MatchPick) => void) => () => void;
    /** The reader's pick, passed on while they are the one who leads. */
    readonly setMatch?: (choice: { readonly mode: string; readonly difficulty: string }) => void;
    /** Called with every change another player made to the world they share:
     *  who, whether they lead, and what the game said; returns how to stop.
     *  Absent on a host older than this. */
    readonly onWorld?: (
        listener: (change: { from: string; host: boolean; event: unknown }) => void
    ) => () => void;
    /** A change the reader's game made, passed on to the other players. */
    readonly sendWorld?: (event: unknown) => void;
    /** For a party game: the reader's seat in the call's match of it, asked
     *  again whenever the game is drawn. */
    readonly partySeat?: () => Promise<CallPartySeat | null>;
    /** The call's own controls, for the game to offer inside its frame, where
     *  the keyboard, a gamepad or a touch screen can reach them while the
     *  call's bar cannot. Absent where there is no call to control (a lobby). */
    readonly controls?: CallActivityControls;
}

/** What a game may do to the call it is played in. */
export interface CallActivityControls {
    readonly micOn: boolean;
    readonly toggleMic: () => void;
    /** Stop playing and go back to the call. */
    readonly leaveGame: () => void;
    readonly leaveCall: () => void;
}

/** One open party match, as its invite card and the invite itself need it. */
export interface PartyMatchFacts {
    /** The game's name in the asked-for language. */
    readonly game: string;
    /** Whose match it is: only they invite to it from here. */
    readonly ownerId: string;
    /** Whether somebody without the permissions below may still sit down. */
    readonly guests: boolean;
    /** What a signed-in person needs to sit down otherwise. */
    readonly permissions: readonly Permission[];
    /** The address that joins the match. */
    readonly path: string;
}

export interface TvGames {
    /** A game by its id, and whether it is a party game played in a match. */
    readonly find: (gameId: string) => Promise<{ readonly party: boolean } | null>;
    /** Whether this token is the host's of a running match of this game, opened by this person. */
    readonly hosts: (
        gameId: string,
        code: string,
        token: string,
        userId: string
    ) => Promise<boolean>;
    /** Ends a match on the word of its host's token. */
    readonly end: (code: string, token: string) => Promise<void>;
}

export interface AppExtension {
    /** Its games as a Polaris TV shows them (lib/tv/show). */
    readonly tvGames?: TvGames;
    /** The catalog id of the app, the one its install row carries. */
    readonly id: string;

    /**
     * The weather outside this account's home, by the app's own rules of whose
     * home is whose, or null when it knows none.
     */
    readonly outsideWeather?: (user: SessionUser) => Promise<OutsideWeather | null>;

    /** The scheduled jobs it runs. They only run while it is installed. */
    readonly jobs?: () => readonly AppJob[];

    /**
     * The automation node types it contributes (triggers, conditions, actions).
     * Import the implementations lazily inside: the registry loads every
     * extension module on boot.
     */
    readonly automationNodes?: () => Promise<readonly AutomationServerNode[]>;

    /** Which of its node types a scene can switch off again: an automation
     *  with one of them may be offered as a scene. */
    readonly sceneSteps?: readonly string[];

    /**
     * It draws a simple "When / Only if / Do" editor for graphs made of its
     * nodes: its slot of kind `automation-builder`, given the whole graph.
     */
    readonly automationBuilder?: boolean;

    /**
     * What does each automation step its manifest declares (`automationSteps`),
     * by step type. The dashboard checks the settings against the declared
     * fields, the run-as account against the step's permission and the answer
     * against its declared output before and after asking; a handler only does
     * the work. Import the implementations lazily inside.
     */
    readonly automationSteps?: () => Promise<Readonly<Record<string, AppStepHandler>>>;

    /**
     * The answers to the data feeds its manifest provides (`feeds.provides`),
     * keyed by contract ("venue-ledger/1"). The host has already checked that
     * the consumer declared the contract and that the person holds the feed's
     * permission. Import the implementations lazily inside.
     */
    readonly feedHandlers?: () => Promise<Readonly<Record<string, AppFeedHandler>>>;

    /**
     * The runs an automation it moved to the central engine had before the
     * move, newest first, read-only: `legacyRef` is the one it imported it with.
     */
    readonly automationHistory?: (legacyRef: string) => Promise<readonly LegacyRunRow[]>;

    /**
     * What the editor should warn about in an automation of this app that the
     * graph alone cannot say - such as several automations setting each other
     * off. `others` are this automation's siblings of the same origin (live
     * ones, with their graphs); the answer is words in the viewer's language,
     * never blocking.
     */
    readonly automationWarnings?: (input: {
        readonly actorId: string;
        readonly automationId: string;
        readonly name: string;
        readonly graph: unknown;
        readonly others: readonly {
            readonly id: string;
            readonly name: string;
            readonly graph: unknown;
        }[];
    }) => Promise<readonly { readonly node?: string; readonly text: string }[]>;

    /**
     * What the central automations list shows when it is filtered to the
     * automations this app made (`/automations?app=<id>&ref=<ref>`): the names
     * its filter chips read, and what it draws beside the list. `ref` is the
     * thing of the app the filter names, such as a place; null is all of them.
     * Null when this viewer has nothing of the app to filter by.
     */
    readonly automationsFilter?: (ref: string | null) => Promise<AppAutomationsFilter | null>;

    /** The backup sources it provides, by resource kind. */
    readonly backupSources?: () => Readonly<Partial<Record<BackupSource["kind"], BackupSource>>>;

    /** The image a release of one of its services runs, when the app decides it
     *  rather than the stored one. Undefined leaves the stored image alone. */
    readonly releaseImage?: (
        storedImage: string | undefined,
        env: Readonly<Record<string, string>>
    ) => string | undefined;

    /** Variables a release running this image always gets, over the stored
     *  environment, so an install made before they existed has them on its next
     *  deploy. Undefined adds nothing. `env` is the stored environment, for a
     *  variable that has to be rewritten for the image rather than added. */
    readonly releaseEnv?: (
        imageRef: string | undefined,
        env: Readonly<Record<string, string>>
    ) => Readonly<Record<string, string>> | undefined;

    /** Whether an install's settings describe a server that loads plugins, which
     *  decides whether plugin-only settings are kept when it is installed. Null
     *  for a catalog app this extension does not know. */
    readonly pluginServer?: (catalogId: string, env: ReadonlyMap<string, string>) => boolean | null;

    /** Before one of its installs is stopped or redeployed: write out what only
     *  lives in memory. */
    readonly beforeStop?: (ownerId: string, installedAppId: string) => Promise<void>;

    /** When one of its installs is started by hand. */
    readonly afterStart?: (installedAppId: string) => Promise<void>;

    /** After an install was started or stopped from its screen: tell what listens
     *  (its automation events). Each app checks the install is one of its own. */
    /**
     * The routes of its own REST API that answer a Polaris API key (host API
     * 1.5), for the API reference and the OpenAPI document. Listed only while it
     * is installed; each path must be under `/api/<its id>/`.
     */
    readonly apiRoutes?: () => Promise<readonly AppApiRoute[]>;

    readonly afterPowerSwitched?: (
        ownerId: string,
        installedAppId: string,
        running: boolean
    ) => Promise<void>;

    /** Before an install's data is purged: remove the files it wrote outside the
     *  database (recordings, pictures), while the rows that find them still exist.
     *  Throws when any file could not be removed, so those rows are kept. */
    readonly purgeInstallFiles?: (installedAppId: string) => Promise<void>;

    /**
     * A container was found running under one of its services that is recorded
     * as stopped. True when the app takes the service as running again - its own
     * guard stopped it, and somebody has since brought it up - and has recorded
     * that, so the container is left alone rather than stopped.
     */
    readonly adoptsRunningService?: (ownerId: string, applicationId: string) => Promise<boolean>;

    /** Fold older install rows into the app's own, when a screen that lists
     *  installs is opened. */
    readonly adopt?: (ownerId: string) => Promise<unknown>;

    /** The titles of the events among these ids that this account may read,
     *  for a pasted calendar link to show as a named chip. */
    readonly eventTitles?: (
        userId: string,
        ids: readonly string[]
    ) => Promise<Readonly<Record<string, string>>>;

    /** The busy events reaching a window, by person, for automatic status
     *  ("In a meeting"). Titles are for the account itself; the dashboard
     *  never says them to anybody else. */
    readonly presenceBusy?: (
        asks: readonly {
            readonly userId: string;
            readonly calendarIds: readonly string[] | null;
            readonly zone: string;
        }[],
        window: { from: Date; to: Date }
    ) => Promise<ReadonlyMap<string, readonly BusyEvent[]>>;

    /** The calendars a person may pick from for automatic status. */
    readonly presenceCalendars?: (
        userId: string
    ) => Promise<readonly { id: string; name: string; color: string }[]>;

    /** The reader's next events, for the Overview card, soonest first. */
    readonly upcomingEvents?: (userId: string, limit: number) => Promise<readonly UpcomingEvent[]>;

    /** What this account pinned inside it, for its rail, in order. Only what
     *  the account may open. */
    readonly favorites?: (userId: string) => Promise<readonly AppFavorite[]>;

    /** Its records whose name matches, for search's `/records`; with no query,
     *  the ones changed most recently. Only what this account may open. */
    readonly searchRecords?: (
        userId: string,
        query: string,
        limit: number
    ) => Promise<readonly AppRecordHit[]>;

    /** Its servers, for the overview card. */
    readonly gameServerSummaries?: (userId: string) => Promise<readonly GameServerSummary[]>;

    /** One server's address and release, for the card a person gets in Chat when
     *  they are let onto it. The caller has already checked who may read it. */
    readonly gameServerCard?: (
        ownerId: string,
        installedAppId: string
    ) => Promise<GameServerCardFacts | null>;

    /** Where one player on a server may connect from, for the invite card the
     *  player gets in Chat. The caller has already checked who may read it. */
    readonly gamePlayerJoinFrom?: (
        ownerId: string,
        installedAppId: string,
        player: string
    ) => Promise<GamePlayerJoinFrom | null>;

    /**
     * The tools it offers connected assistants over MCP. Listed, callable and
     * offered as scopes only while the app is installed; each tool names a
     * scope from core's table (`lib/mcp/scope-table.ts`) and enforces access
     * with the app's own rules. Loaded when asked, so the tools' modules are
     * not imported with the registry. See docs/installable-apps-plan.md.
     */
    readonly mcpTools?: () => Promise<readonly AppMcpTool[]>;

    /**
     * What does each MCP tool its manifest declares (`mcpTools`), by tool name.
     * The dashboard lists the tool from the manifest, checks the caller's scope
     * and permission and the input against the declared fields before asking,
     * and the answer against the declared output after; a handler only does the
     * work. Import the implementations lazily inside.
     */
    readonly mcpToolHandlers?: () => Promise<Readonly<Record<string, AppMcpToolHandler>>>;

    /**
     * What answers each Chat slash command its manifest declares
     * (`chatCommands`), by name. Chat has already checked the writer is in the
     * conversation, holds the command's permission and is within the rate
     * limit; the answer is posted under the app's name as a reply.
     */
    readonly chatCommandHandlers?: () => Promise<Readonly<Record<string, AppChatCommandHandler>>>;

    /**
     * What a person reads for each of those tools, by tool name, in their
     * language: the list behind a permission's info button on the consent
     * screen and on a connected app's permissions. One for every tool it
     * offers, from the app's own catalogs (`mcp-tools.json`); a test holds it
     * to that.
     */
    readonly mcpToolLabels?: (locale: Locale) => Promise<Readonly<Record<string, string>>>;

    /**
     * How `polaris_search` finds its things: one provider per kind of thing,
     * each naming the scope it needs and enforcing the app's own reach, built
     * with `host.mcp.defineSearch`. Asked only while the app is installed,
     * like its tools. See `lib/mcp/search.ts`.
     */
    readonly mcpSearch?: () => Promise<readonly AppMcpSearchProvider[]>;

    /**
     * What answers each `polaris_search` provider its manifest declares
     * (`mcpSearch`), by provider id. The host has already checked the caller
     * holds the provider's permission; the handler enforces anything finer and
     * answers candidates, each checked against the hit shape (its `next` naming
     * only the app's own tools). An app the catalog delivers is searched only
     * through these: its bundle's `mcpSearch` is not asked.
     */
    readonly mcpSearchHandlers?: () => Promise<Readonly<Record<string, AppMcpSearchHandler>>>;

    /**
     * What each MCP resource its manifest declares (`mcpResources`) reads, by
     * resource name. The host has already checked the caller holds the
     * resource's permission and matched the address; a JSON resource answers
     * `data`, a text one `text`. Prompts need nothing here: they are the
     * manifest's own words.
     */
    readonly mcpResourceHandlers?: () => Promise<Readonly<Record<string, AppMcpResourceHandler>>>;

    /**
     * What it offers a Stream Deck: keys and dials bound to its own MCP tools
     * (`AppDeckAction`), so a deck reaches exactly what an assistant does,
     * through the same checks. Asked only while the app is installed.
     */
    readonly deckActions?: () => Promise<readonly AppDeckAction[]>;

    /** The games people in a call can play together. Asked only when somebody
     *  in a call opens the games button. */
    readonly callActivities?: (locale: Locale) => Promise<readonly CallActivityGame[]>;

    /** The reader's seat in the match a call (`key`) plays one of its party
     *  games in. Asked only after the dashboard checked the reader is admitted
     *  to that call and may play there. */
    readonly callPartySeat?: (
        key: string,
        gameId: string,
        person: { readonly id: string; readonly name: string; readonly locale?: string }
    ) => Promise<CallPartySeat>;

    /** The ports the router has to forward for it. */
    readonly forwardedPorts?: () => Promise<readonly GamePortRow[]>;

    /** The cards it offers for the Overview - see `AppWidgetDefinition`. */
    readonly overviewWidgets?: () => readonly AppWidgetDefinition[];

    /** The same, with the advice the Domains card shows, knocking when asked. */
    readonly readForwardedPorts?: (probe: boolean) => Promise<GamePortsReading>;

    /** One bounded page of that reading - searched, filtered and sorted in the
     *  database - knocking only on the page's running, unproven servers. */
    readonly readForwardedPortsPage?: (
        query: GamePortsQuery,
        probe: boolean
    ) => Promise<GamePortsPage>;

    /** What the firewall shows above the web rules for a service it runs. */
    readonly firewallSlot?: (ownerId: string, applicationId: string) => Promise<AppSlot | null>;

    /**
     * What it draws in the header of every screen, beside the bell - Calendar's
     * running timers, say. Asked once per page frame, so it must not read
     * anything: the component it names reads its own data in the browser, and
     * draws nothing while there is nothing to show.
     */
    readonly headerSlot?: () => AppSlot | null;

    /**
     * Text translation it offers the rest of Polaris: the selection menu, a
     * chat message's menu and live chat translation call it. Plain data, so it
     * crosses to the browser as it is.
     */
    readonly textTranslation?: () => TextTranslationOffer;

    /** The panel an installed-app page draws for one of its installs. */
    readonly installedPanelSlot?: (install: ExtensionInstall) => Promise<AppSlot | null>;
    /**
     * The section it adds to a connections hub - Profile > Connections, or an
     * organization's - for the accounts it connects itself. The slot's root
     * element carries `id="connection-<app id>"` so `?provider=<app id>` can
     * point at it. Null when this viewer has nothing of it to see.
     */
    readonly connectionsSlot?: (viewer: ConnectionsViewer) => Promise<AppSlot | null>;

    /** Work started once when the dashboard boots. Must not wait on anything:
     *  the server is still starting. */
    readonly onBoot?: () => void;

    /** Whether this account reaches the app without holding its permission -
     *  somebody lent one item of it. */
    readonly reaches?: (userId: string) => Promise<boolean>;

    /** An invite that carried a link to one of its things was claimed. The
     *  inviter has already been re-checked; an app that does not know the kind
     *  leaves it. */
    readonly claimLink?: (claim: {
        readonly userId: string;
        readonly installedAppId: string;
        readonly grantedById: string;
        readonly link: PendingAppLink;
    }) => Promise<void>;

    /**
     * Show one Chat message to one account inside whatever this app runs that
     * the account is playing on right now, where only they see it. Called only
     * for an account that turned it on and that the message would have
     * interrupted anyway - see `chat/game-relay`. Nothing to do is not a
     * failure: most of the time nobody is playing.
     */
    readonly relayChatMessage?: (message: RelayedChatMessage) => Promise<void>;

    /** Whether a message could reach this account in the game at all: the app
     *  knows which of its players is them. Until it does, the setting that
     *  chooses which messages go there is not offered. */
    readonly chatRelayReady?: (userId: string) => Promise<boolean>;

    /** Whether a channel the app declared in its manifest (`notificationChannels`)
     *  can be made by this account yet. Absent, every one of its choices can. */
    readonly notificationSettingReady?: (settingId: string, userId: string) => Promise<boolean>;

    /** The accounts with a player on one of this app's servers right now, by
     *  its own record of who is on: the only accounts a message in a channel
     *  could reach in the game. Bounded by who is playing, not by how many
     *  accounts there are. */
    readonly chatRelayAccounts?: () => Promise<readonly string[]>;

    /**
     * Which of these accounts are playing on one of this app's servers right
     * now, by the app's own record of who is on and its own rule for which
     * player is which account. Asked for a page of faces at a time, so it must
     * be one or two indexed reads rather than a question to any server.
     */
    readonly playingNow?: (userIds: readonly string[]) => Promise<readonly PlayingNow[]>;

    /**
     * Which of these machines on the local network are things of this app, by
     * hardware address first and current address second. Asked once for a whole
     * list, so it is a fixed handful of queries however long the list is.
     */
    readonly lanDevices?: (addresses: readonly LanAddress[]) => Promise<readonly AppLanDevice[]>;

    /** The televisions of this app that one account reaches, with their LAN addresses. */
    readonly tvsOnNetwork?: (viewer: import("@/lib/session").SessionUser) => Promise<AppTvs>;

    /**
     * Switch on one of those televisions as this account, by the app's own rules
     * of who may. Null when the app cannot; `error` is a sentence for the reader.
     */
    readonly powerOnTv?: (
        viewer: import("@/lib/session").SessionUser,
        id: string,
        /** An app to open once it is on, by name; ignored by an older app. */
        open?: string
    ) => Promise<{ readonly error?: string } | null>;

    /**
     * The televisions of this app the account can reach, by the app's own rules of
     * who sees what, for the screen that says what each can install.
     */
    readonly televisions?: (user: SessionUser) => Promise<readonly AppTelevision[]>;

    /**
     * The app's records an automation's notice may open, as this account
     * reaches them: a searched page, or those named by `ids`.
     */
    readonly noticeRecords?: (
        user: SessionUser,
        ask: AppNoticeRecordQuery
    ) => Promise<AppNoticeRecordPage>;

    /**
     * The servers of this app one account played on lately, newest first and
     * one entry per server, by the same rule `playingNow` uses for which player
     * is which account. Visits that ended at or after `since`, at most `limit`.
     */
    readonly playedRecently?: (
        userId: string,
        since: Date,
        limit: number
    ) => Promise<readonly PlayedRecently[]>;

    /**
     * Which of these Chat conversations one of its things is linked to - a game
     * server whose operator chose the group or the channels it talks through.
     * Chat draws a badge on each, and offers the commands it lists.
     */
    readonly chatGameLinks?: (channelIds: readonly string[]) => Promise<readonly ChatGameLink[]>;

    /**
     * The answers to a command somebody wrote in a conversation (`/online`,
     * without the slash). Empty when it is not one of its commands, or not a
     * conversation it is linked to. The writer is already a member: Chat let
     * them write there.
     */
    readonly answerChatCommand?: (input: {
        readonly channelId: string;
        readonly command: string;
    }) => Promise<readonly string[]>;

    /**
     * A message said in a conversation, whatever anybody's own settings, for an
     * app that shows a linked channel to everybody inside what it runs. Nothing
     * to do is not a failure: most channels are linked to nothing.
     */
    readonly relayChannelMessage?: (message: RelayedChannelMessage) => Promise<void>;

    /**
     * Whether one of its things shows this conversation's messages to everybody
     * inside what it runs right now - what `relayChannelMessage` would show it
     * on. In a sealed conversation that is what lets the game bridge, a member
     * the server runs, join the group and open what it shows. One or two
     * indexed reads: it is asked on every MLS operation of the bridge.
     */
    readonly showsChatChannel?: (channelId: string) => Promise<boolean>;

    /**
     * The bans, timeouts and kicks its servers put on the players linked to this
     * account, for its Account standing page: those in force, and recent ones.
     * They are the servers' decisions, not Polaris's, and are drawn apart.
     */
    readonly gameSanctions?: (userId: string) => Promise<readonly GameSanction[]>;

    /* ---------------------------------------------------------------------- */
    /* Update timing (refactor/apps-automations-hooks)                        */
    /* ---------------------------------------------------------------------- */

    /**
     * Whether people are in the middle of work in it right now that an
     * update's restart would cut - a venue taking orders. A scheduled install
     * steps back while any installed app says so (`lib/update-busy.ts`). One or
     * two indexed reads: asked every time an install comes due.
     */
    readonly busyNow?: (now: Date) => Promise<boolean>;

    /**
     * Moments people worked in it since `since`, at most `limit` per kind of
     * record, for working out the hour an update waits for
     * (`quietHour` in `lib/update-changelog.ts`). Bounded reads of one column.
     */
    readonly activitySamples?: (since: Date, limit: number) => Promise<readonly Date[]>;

    /* ---------------------------------------------------------------------- */
    /* Profile badges (refactor/apps-automations-shortcuts-badges)            */
    /* ---------------------------------------------------------------------- */

    /**
     * The raw value of each progress badge its manifest declares
     * (`polaris.integrations.badges`), by badge id, for one account: games
     * joined, hours on a server. Bounded, indexed reads on the account; an id
     * it leaves out is not counted this time, and nothing earned is taken back.
     */
    readonly badgeValues?: (userId: string) => Promise<Readonly<Record<string, number>>>;
}

/**
 * Where an app translates text, as core's screens reach it - over HTTP, never
 * by importing the app.
 *
 * `endpoint` answers GET with `{ engines[], defaultTarget, charLimit }` and
 * POST `{ texts[], from, to }` with `{ texts[], detected }`; `page` is where
 * the app's own screen opens.
 */
export interface TextTranslationOffer {
    readonly appId: string;
    readonly endpoint: string;
    readonly page: string;
    /**
     * The app's browser module whose export makes the engines that run on the
     * reader's device: the app names it by module id (its path under `src/`,
     * no extension), and core answers the shell with where it is served. Its
     * export is called with one argument, the sentence a failure without a
     * reason is shown as, and returns `{ browser, local }`.
     */
    readonly device?: { readonly module: string; readonly name: string; readonly src?: string };
}

/** A tool an app offers over MCP, its input type already erased by
 *  `defineTool` (`host.mcp.defineTool`). */
export type AppMcpTool = McpTool<never>;

/** A key or dial an app offers a Stream Deck. */
export type { AppDeckAction };

/** A search provider an app offers `polaris_search`. */
export type AppMcpSearchProvider = McpSearchProvider;

/** Something pinned inside an app, as its rail lists it. */
export interface AppFavorite {
    readonly id: string;
    /** As the app's reader named it: drawn as it is. */
    readonly label: string;
    readonly href: string;
}

/** One record an app found for search. */
export interface AppRecordHit {
    readonly id: string;
    readonly label: string;
    /** What kind of record it is, and where it lives. */
    readonly detail: string;
    readonly href: string;
}

/** A sanction a game server put on a player linked to an account. */
export interface GameSanction {
    readonly id: string;
    readonly kind: "ban" | "timeout" | "kick";
    /** The game, as people call it: "Minecraft". */
    readonly game: string;
    /** The server, as its owner named it. */
    readonly server: string;
    /** The player it was put on. */
    readonly player: string;
    readonly at: Date;
    /** When a timeout lifts by itself; null for a ban or a kick. */
    readonly until: Date | null;
    /** Whether it still keeps them out. */
    readonly active: boolean;
    readonly reason: string | null;
}

/** A command an app answers in a conversation linked to it. */
export interface ChatCommandSpec {
    /** What is typed after the slash. */
    readonly name: string;
    /** One line, for the list the composer shows. */
    readonly description: string;
}

/** One Chat conversation an app's thing is linked to. */
export interface ChatGameLink {
    readonly channelId: string;
    readonly installedAppId: string;
    /** Whose shelf the thing is on, for deciding who may open it. */
    readonly ownerId: string;
    /** What its page calls it. */
    readonly name: string;
    /** The game it runs, by name ("Minecraft"). */
    readonly game: string;
    /** The game's mark, served from `public/logos`. */
    readonly logo: string;
    /** The commands it answers here. Empty where it only feeds the call. */
    readonly commands: readonly ChatCommandSpec[];
    /** Whether it shows this conversation's messages to everybody playing
     *  (`showsChatChannel`). Absent from an older app: taken as not. */
    readonly shows?: boolean;
}

/** One message said in a conversation, on its way to everybody in a game. */
export interface RelayedChannelMessage {
    readonly channelId: string;
    /** Who wrote it, named by the app only once it has somewhere to show it. */
    readonly authorId: string;
    /** What the conversation is called. */
    readonly conversation: string;
    readonly text: string;
    readonly files: string | null;
    readonly poll: readonly string[] | null;
    readonly forwarded: boolean;
}

/** Somebody on one of an app's servers, as their presence card says it. */
export interface PlayingNow {
    readonly userId: string;
    /** The game, as people call it: "Minecraft". */
    readonly game: string;
    /** The server, as its owner named it. */
    readonly server: string;
    /** When this visit started. */
    readonly since: Date;
    /** The installed server, for its picture. */
    readonly installedAppId?: string;
    /** The game catalog's id (`minecraft`), for its mark. */
    readonly gameId?: string;
    /** Where the server's own picture is served from, when it can have one. */
    readonly imageUrl?: string | null;
}

/** A visit that has ended, as a profile's "Recent activity" draws it. */
export interface PlayedRecently {
    /** The game, as people call it: "Minecraft". */
    readonly game: string;
    /** The server, as its owner named it. */
    readonly server: string;
    /** When the visit ended. */
    readonly endedAt: Date;
    readonly installedAppId: string;
    /** The game catalog's id (`minecraft`), for its mark. */
    readonly gameId?: string;
    readonly imageUrl?: string | null;
}

/** One Chat message on its way into a game, already decided to be wanted. */
export interface RelayedChatMessage {
    /** Whose screen it goes to. */
    readonly userId: string;
    readonly author: string;
    /** What the conversation is called from the reader's side. */
    readonly conversation: string;
    /** Whether it is a channel rather than a direct message or a group. */
    readonly inChannel: boolean;
    /** The words, plain - a poll's question - or empty when there are none. */
    readonly text: string;
    /** What files it carries, as a label ("Photo", "3 files", a file's name),
     *  or null for none. */
    readonly files: string | null;
    /** A poll's answers, in order, or null when it is not a poll. */
    readonly poll: readonly string[] | null;
    /** Whether it was forwarded from another conversation. */
    readonly forwarded: boolean;
    /** The conversation it was said in. */
    readonly channelId: string;
}

/* -------------------------------------------------------------------------- */
/* Overview cards                                                              */
/* -------------------------------------------------------------------------- */

/**
 * A card an installed app offers for the Overview.
 *
 * Generic on purpose: an app says what to show and what can be pressed, as
 * data, and the dashboard draws it with its own components - so any app can
 * add a card without shipping a component of its own, and every card looks like
 * every other one. What a card watches is a list of the app's own ids that the
 * reader picked (`targets`); everything shown about them, and whether the reader
 * may still see or operate each one, is the app's to answer on every read and
 * every press - the stored list is a preference, never a grant.
 *
 * Every function runs inside the reader's request, so an app checks the session
 * the way its own screens and actions do.
 */
/** One manifest-declared automation step's work, handed settings already checked. */
export type AppStepHandler = (
    input: Readonly<Record<string, unknown>>,
    context: {
        /** The account the automation runs as, already holding the step's permission. */
        readonly actorId: string;
        readonly automationId: string;
        /** What started the run: the trigger's payload. */
        readonly trigger: Readonly<Record<string, unknown>>;
    }
) => Promise<{ readonly output?: Record<string, unknown>; readonly refused?: string }>;

/**
 * One provided data feed's answer to a consumer, for one person. What goes in
 * and out is the contract's, which core never reads: plain JSON, capped.
 */
export type AppFeedHandler = (
    input: Readonly<Record<string, unknown>>,
    context: {
        /** The person the consumer reads for, already holding the feed's permission. */
        readonly userId: string;
        /** The app asking, which declared it consumes the contract. */
        readonly consumer: string;
    }
) => Promise<{ readonly output?: unknown; readonly refused?: string }>;

/** One manifest-declared Chat command's answer: a reply, or a refusal only the writer sees. */
export type AppChatCommandHandler = (input: {
    /** What followed the command's name, trimmed. */
    readonly text: string;
    readonly channelId: string;
    /** The writer, already holding the command's permission. */
    readonly userId: string;
}) => Promise<{ readonly reply?: string; readonly refused?: string }>;

/** One manifest-declared MCP resource's text, for the values its address took. */
export type AppMcpResourceHandler = (
    values: Readonly<Record<string, string>>,
    context: {
        /** The caller's account, already holding the resource's permission. */
        readonly userId: string;
    }
) => Promise<{ readonly data?: unknown; readonly text?: string; readonly refused?: string }>;

/** One manifest-declared `polaris_search` provider's work: candidates for the query, at most `limit`. */
export type AppMcpSearchHandler = (
    query: string,
    context: {
        /** The caller's account, already holding the provider's permission. */
        readonly userId: string;
    },
    limit: number
) => Promise<readonly (Omit<McpSearchHit, "kind"> & { readonly kind?: string })[]>;

/** One manifest-declared MCP tool's work, handed input already checked. */
export type AppMcpToolHandler = (
    input: Readonly<Record<string, unknown>>,
    context: {
        /** The caller's account, already holding the tool's permission. */
        readonly userId: string;
    }
) => Promise<{ readonly output?: Record<string, unknown>; readonly refused?: string }>;

export interface AppWidgetDefinition {
    /** Unique within the app, and stable: it is stored in layouts. */
    readonly kind: string;
    /** How wide it starts. */
    readonly defaultSize: "sm" | "md" | "lg" | "xl";
    /**
     * What a reader needs to add it, see it and press it: one of the app's own
     * permissions. Checked by the dashboard before the app is asked; a card
     * already on an Overview whose reader lost it says so instead of reading.
     */
    readonly permission?: string;
    /** The name and one line about it, in the reader's language. */
    readonly describe: () => Promise<{ readonly label: string; readonly hint: string }>;
    /** What the reader may pick for it, or an empty list when there is nothing
     *  to pick (or they may see none of it). */
    readonly targets: () => Promise<readonly AppWidgetTarget[]>;
    /** What to draw for these targets. Ids the reader may no longer see are
     *  left out rather than reported. */
    readonly read: (targets: readonly string[]) => Promise<AppWidgetView>;
    /** Press one of the controls `read` drew. Refused in a sentence, through
     *  the same checks the app's own screens use. */
    readonly act?: (
        targets: readonly string[],
        input: AppWidgetInput
    ) => Promise<{ readonly error?: string }>;
}

/** Something a card can watch, as the picker lists it. */
export interface AppWidgetTarget {
    readonly id: string;
    readonly label: string;
    /** Where it is, or what it is - the second line of the picker. */
    readonly detail?: string;
}

/** One figure about one target. */
export interface AppWidgetReading {
    readonly label: string;
    readonly value: string;
    readonly tone?: "ok" | "warn" | "bad";
}

/** Something a card lets the reader change about one target. `disabled` is the
 *  reason it cannot be changed right now, said where the control is. */
export type AppWidgetControl =
    | {
          readonly kind: "toggle";
          readonly id: string;
          readonly label: string;
          readonly on: boolean;
          readonly disabled?: string | null;
      }
    | {
          readonly kind: "number";
          readonly id: string;
          readonly label: string;
          readonly value: number | null;
          readonly min: number;
          readonly max: number;
          readonly step: number;
          readonly unit: string;
          readonly disabled?: string | null;
      }
    | {
          /** One of a few named settings, such as an air conditioner's mode. */
          readonly kind: "choice";
          readonly id: string;
          readonly label: string;
          readonly value: string | null;
          readonly options: readonly { readonly value: string; readonly label: string }[];
          readonly disabled?: string | null;
      }
    | {
          /** A button that does one thing, such as locking a door. `confirm` is
           *  what the button says on a second press it waits for, for an action
           *  nobody should set off by brushing it. */
          readonly kind: "action";
          readonly id: string;
          readonly label: string;
          readonly confirm?: string;
          readonly disabled?: string | null;
      };

/** One target as a card draws it. */
export interface AppWidgetItem {
    readonly id: string;
    readonly title: string;
    readonly subtitle?: string;
    /** Its state in a word ("On", "Cooling"), with how it should read. */
    readonly state?: string;
    readonly tone?: "ok" | "warn" | "bad" | "off";
    readonly readings: readonly AppWidgetReading[];
    readonly controls: readonly AppWidgetControl[];
    /** Where its own screen is. */
    readonly href?: string;
}

export interface AppWidgetView {
    readonly items: readonly AppWidgetItem[];
}

/** One press on a card. Validated by the dashboard before an app sees it. */
export interface AppWidgetInput {
    readonly item: string;
    readonly control: string;
    /** A toggle's on, a number's value, a choice's option; an action sends true. */
    readonly value: boolean | number | string;
}

// ---------------------------------------------------------------------------
// Sharing an app's own things (BUG-0230)
//
// Declared here by interface merging, apart from the hooks above, so the
// sharing layer's additions stay in one block. The vocabulary of a subject
// (its capabilities, who it may go to, its table) is the app's manifest
// (`polaris.shareSubjects`, registered with `registerAppShareSubjects`); what
// only code can answer is here.
// ---------------------------------------------------------------------------

/** What only the app can say about one of its share subjects. */
export interface AppShareResolver {
    /**
     * Whether this account may hand the thing to somebody else: the strongest
     * standing it has, never being able to open it. False refuses the share.
     */
    readonly mayShare: (
        user: { readonly id: string; readonly isAdmin: boolean },
        subjectId: string
    ) => Promise<boolean>;
    /** The owner's account id for each of these ids, for "People with access". */
    readonly owners?: (
        subjectIds: readonly string[]
    ) => Promise<readonly (readonly [string, string | null])[]>;
    /** Whether an id has the shape this subject names; a UUID when absent. */
    readonly validId?: (subjectId: string) => boolean;
    /** Where the person it was shared with finds it, or null for no link. */
    readonly href?: (subjectId: string) => string | null;
    /**
     * The organization that owns it, or null for a personal one: the share
     * dialog then offers that organization's people, teams and roles only.
     * Absent means no organization owns this subject's things.
     */
    readonly ownerOrg?: (subjectId: string) => Promise<string | null>;
}

export interface AppExtension {
    /** A party match still open to join, for its chat invite card, or null. */
    readonly partyMatch?: (code: string, locale: Locale) => Promise<PartyMatchFacts | null>;
    /** By subject (`crm.record`), what only its code answers about sharing it.
     *  Each subject must also be declared in the app's `shareSubjects`. */
    readonly shareResolvers?: () => Promise<Readonly<Record<string, AppShareResolver>>>;
    /** What its public pages preview as in a chat: its manifest's `linkPreview`,
     *  per locale (`en-US` at least). Never the page's own name. */
    readonly linkPreview?: {
        readonly label: Readonly<Record<string, string>>;
        readonly description: Readonly<Record<string, string>>;
    };
}

/** How the sky is drawn: one drawing and one word each. */
export type SkyGroup =
    "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

/** The weather outside one account's home. Temperatures in Celsius. */
export interface OutsideWeather {
    /** What they call the place; the town, or empty, when it is where the server is. */
    readonly place: string;
    readonly group: SkyGroup;
    readonly temperature: number;
    readonly high: number | null;
    readonly low: number | null;
}

/** One route of an app's REST API, as the Polaris API reference lists it. */
export interface AppApiRoute {
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /** OpenAPI path template, `{name}` for a segment, under `/api/<app id>/`. */
    readonly path: string;
    readonly summary: string;
    /** The permission a key needs: one of the app's own. */
    readonly scope: string;
    /** Changes something. */
    readonly changes: boolean;
}

/** What an app knows about televisions for one account. */
export interface AppTvs {
    /** `id` is what `powerOnTv` takes. Absent on an app older than that. */
    readonly tvs: readonly {
        readonly id?: string;
        readonly name: string;
        readonly address: string;
    }[];
    /** Whether the account may also see TVs found by searching the network. */
    readonly network: boolean;
}

/** One television an app has; the registry adds the app's name. */
export type AppTelevision = Omit<OwnTv, "app">;

/** One machine on the local network, as `lanDevices` is asked about it. */
export interface LanAddress {
    /** Uppercase with colons. */
    readonly mac: string;
    /** Its current IPv4 or IPv6 address; null when it is not online. */
    readonly ip: string | null;
}

/** What an app knows one of those machines as. */
export interface AppLanDevice {
    /** The `mac` it was asked about. */
    readonly mac: string;
    readonly name: string;
    /** Null for a hub or bridge holding several kinds of thing. */
    readonly type: import("@/lib/router/equipment/clients/merge").ListedType | null;
    /** A path in this dashboard. */
    readonly href: string;
}

export interface AppNoticeRecordQuery {
    readonly type: "device" | "camera" | "panel";
    readonly query: string;
    readonly cursor: string | null;
    readonly ids?: readonly string[];
}

export interface AppNoticeRecordPage {
    readonly items: readonly {
        readonly id: string;
        readonly name: string;
        readonly detail: string | null;
        /** A path of this dashboard. */
        readonly href: string;
    }[];
    readonly next: string | null;
}
