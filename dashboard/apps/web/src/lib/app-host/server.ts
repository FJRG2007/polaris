/**
 * What the dashboard offers installable apps on the server: the contract.
 *
 * An app never imports the dashboard's modules (see @polaris/app-host and
 * docs/installable-apps-plan.md); it takes these instead. Each area is one
 * dashboard module and names only what apps actually use, so this file is the
 * whole of what an app can reach - adding to it widens what every app may do,
 * and taking something away breaks the apps that used it at compile time.
 *
 * Loaded on first use rather than imported here: this module is imported
 * wherever an app's code may run, and the services behind it reach the
 * database, the session and the container runtime. A test that replaces one
 * of those modules therefore replaces it for the apps too.
 *
 * Imported for its effect by everything that can run an app's server code:
 * server start (`instrumentation.ts`), the app registry, and each route an app
 * answers.
 */

import * as mime from "@/lib/mime";
import { McpRefusal, defineMcpTool } from "@/lib/mcp/protocol";
import { StepError, StepRefusal } from "@/lib/automations/types";
import { defineMcpSearch } from "@/lib/mcp/search";
import { portKey } from "@/lib/apps/port-key";
import * as appsCatalog from "@/lib/apps/catalog";
import * as hostAddress from "@/lib/host-address";
import { provideAppHost } from "@polaris/app-host";
import type { LiveGrant } from "@/lib/access/grants";
import * as metricsShared from "@/lib/metrics-shared";
import * as appsPortBlock from "@/lib/apps/port-block";
import * as backupsSchemas from "@/lib/backups/schemas";
import { hostPortForApp } from "@/lib/deploy/host-port";
import * as appsPortAdvice from "@/lib/apps/port-advice";
import * as appsInstallDefaults from "@/lib/apps/install-defaults";
import * as backupsSourcesTypes from "@/lib/backups/sources/types";
import { readInstallConfig } from "@/lib/apps/install-config-value";
import type { InstalledSlotHost } from "@/components/app-extensions/installed-client";
import type {
    AppApiRoute,
    AppAutomationsFilter,
    AppDeckAction,
    AppExtension,
    OutsideWeather,
    AppLanDevice,
    AppTvs,
    AppTelevision,
    LanAddress,
    AppJob,
    AppWidgetDefinition,
    AppStepHandler,
    AppFeedHandler,
    AppMcpToolHandler,
    AppMcpSearchHandler,
    AppMcpResourceHandler,
    AppChatCommandHandler,
    AppWidgetView,
    AppSlot,
    CallActivityHost,
    ChatGameLink,
    ConnectionsViewer,
    RelayedChannelMessage
} from "@/lib/app-extensions/types";
import type { InstallConfig } from "@/lib/apps/install-config";
import type { McpScope } from "@/lib/mcp/scope-table";
import type { McpCaller, McpTool, McpToolResult } from "@/lib/mcp/protocol";
import type { McpSearchHit, McpSearchProvider } from "@/lib/mcp/search";
import type { LinkableConversations } from "@/lib/chat/game-links";
import type { InstallSeed, InstalledAppSetting } from "@/lib/apps/install-service";
import type { InstallAccessEntry, InstallAccessView } from "@/lib/apps/install-sharing";
import type {
    GamePort,
    GamePortRow,
    GamePortsPage,
    GamePortsReading,
    GameReachAdvice
} from "@/lib/apps/port-advice";
import type { GamePortsQuery } from "@/lib/apps/game-ports-query";
import type {
    BackupSource,
    DiscoveredTarget,
    InPlaceCopy,
    SourceResource,
    StagedArtifact
} from "@/lib/backups/sources/types";
import type { SessionUser } from "@/lib/session";
import type { ApiKeyPrincipal } from "@/lib/api-key-auth";
import type { TargetRow } from "@/lib/deploy/runtime";
import type { InstallCopyProgress, InstallCopySource } from "@/lib/apps/install-duplicate";
import type {
    CalendarLink,
    CalendarPerson,
    CalendarTask,
    CalendarTeam,
    SealedSecret
} from "@/lib/calendar-host";
import type { CrmShelf, CrmShelfPerson } from "@/lib/crm-host";
import type { CloudEnrollment } from "@/lib/cloud-servers-host";
import type { AppStorageView } from "@/lib/storage-moves/app-storage";
import type { StorageChoice, StoragePolicy } from "@/lib/storage-moves/placement";

/** A service that is loaded when it is first called, so it always answers later. */
type Later<F> = F extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;

function later<M, K extends keyof M>(load: () => Promise<M>, name: K): Later<M[K]> {
    return (async (...args: unknown[]) => {
        const service = (await load())[name] as unknown as (...a: unknown[]) => unknown;
        return service(...args);
    }) as Later<M[K]>;
}

/** One load per area, shared by every call that arrives while it is on its way. */
function once<M>(load: () => Promise<M>): () => Promise<M> {
    let loading: Promise<M> | undefined;
    return () => (loading ??= load());
}

const load = {
    accessGrants: once(() => import("@/lib/access/grants")),
    pageHooks: once(() => import("@/lib/notifications/outbound-hooks")),
    publicMail: once(() => import("@/lib/app-host/public-mail")),
    publicGate: once(() => import("@/lib/app-host/public-gate")),
    resourceScopes: once(() => import("@/lib/access/resource-scopes")),
    orgResources: once(() => import("@/lib/access/org-resources")),
    accessHolders: once(() => import("@/lib/access/holders")),
    receiptPrinters: once(() => import("@/lib/receipt-print/printers")),
    receiptDeviceJobs: once(() => import("@/lib/receipt-print/device-jobs")),
    receiptDiscover: once(() => import("@/lib/receipt-print/discover")),
    accessForget: once(() => import("@/lib/access/forget")),
    activityLive: once(() => import("@/lib/presence-activity/live")),
    apiKeyAuth: once(() => import("@/lib/api-key-auth")),
    apiSession: once(() => import("@/lib/api-session")),
    automations: once(() => import("@/lib/automations/app-bridge")),
    automationsScenes: once(() => import("@/lib/automations/scenes")),
    automationsAppEvents: once(() => import("@/lib/automations/app-events")),
    automationsGameServerEvents: once(() => import("@/lib/automations/game-server-events")),
    appBundleMigrations: once(() => import("@/lib/app-bundles/migrations")),
    appContainerMetrics: once(() => import("@/lib/app-container-metrics")),
    appsInstallAccess: once(() => import("@/lib/apps/install-access")),
    appsInstallConfig: once(() => import("@/lib/apps/install-config")),
    appsInstallDuplicate: once(() => import("@/lib/apps/install-duplicate")),
    appsInstallPresence: once(() => import("@/lib/apps/install-presence")),
    appsInstallSecret: once(() => import("@/lib/apps/install-secret")),
    appsInstallService: once(() => import("@/lib/apps/install-service")),
    appsInstallSharing: once(() => import("@/lib/apps/install-sharing")),
    appsPortBlockStore: once(() => import("@/lib/apps/port-block-store")),
    appsPortRegistry: once(() => import("@/lib/apps/port-registry")),
    appStorage: once(() => import("@/lib/storage-moves/app-storage")),
    auditService: once(() => import("@/lib/audit-service")),
    backupAccessService: once(() => import("@/lib/backup-access/service")),
    backupsManage: once(() => import("@/lib/backups/manage")),
    calendarHost: once(() => import("@/lib/calendar-host")),
    crmHost: once(() => import("@/lib/crm-host")),
    workspaceHost: once(() => import("@/lib/workspace-host")),
    appFeedsHost: once(() => import("@/lib/app-feeds-host")),
    notesHost: once(() => import("@/lib/notes-host")),
    cloudServersHost: once(() => import("@/lib/cloud-servers-host")),
    remoteDesktopsHost: once(() => import("@/lib/remote-desktops-host")),
    chatGameLinks: once(() => import("@/lib/chat/game-links")),
    chatGameBridge: once(() => import("@/lib/chat/e2ee/sealed-game")),
    chatGameInvites: once(() => import("@/lib/chat/game-server-card-post")),
    chatLive: once(() => import("@/lib/chat/live")),
    chatMatchRoom: once(() => import("@/lib/chat/match-room")),
    chatMeetingEvents: once(() => import("@/lib/chat/meeting-events")),
    chatMeetings: once(() => import("@/lib/chat/meetings")),
    containerFilesService: once(() => import("@/lib/container-files-service")),
    cronOwners: once(() => import("@/lib/cron/owners")),
    cronPass: once(() => import("@/lib/cron/job-context")),
    deckLive: once(() => import("@/lib/deck/live")),
    deployDial: once(() => import("@/lib/deploy/dial")),
    deployHostNetwork: once(() => import("@/lib/deploy/host-network")),
    deployReleases: once(() => import("@/lib/deploy/releases")),
    deployRuntime: once(() => import("@/lib/deploy/runtime")),
    sidecarSwitch: once(() => import("@/lib/sidecar-switch")),
    deployService: once(() => import("@/lib/deploy-service")),
    terminalService: once(() => import("@/lib/terminal-service")),
    domainDns: once(() => import("@/lib/domain-dns")),
    appEdge: once(() => import("@/lib/app-edge")),
    domainService: once(() => import("@/lib/domain-service")),
    domainZones: once(() => import("@/lib/domain-zones")),
    envVarService: once(() => import("@/lib/env-var-service")),
    footageStorage: once(() => import("@/lib/footage-storage")),
    hostService: once(() => import("@/lib/host-service")),
    machinePorts: once(() => import("@/lib/deploy/wireguard/machine-ports")),
    networkLegs: once(() => import("@/lib/router/equipment/leg-service")),
    tvControl: once(() => import("@/lib/cast/tv-control")),
    speakers: once(() => import("@/lib/cast/speakers")),
    tvPlaying: once(() => import("@/lib/tv/playing/service")),
    serverOptions: once(() => import("@/lib/server-options")),
    neighbors: once(() => import("@/lib/storage-whereabouts/neighbors")),
    lanTable: once(() => import("@/lib/router/equipment/clients/table")),
    i18nLocaleService: once(() => import("@/lib/i18n/locale-service")),
    i18nRequest: once(() => import("@/lib/i18n/request")),
    mcpActingUser: once(() => import("@/lib/mcp/acting-user")),
    integrationService: once(() => import("@/lib/integration-service")),
    minecraftRouter: once(() => import("@/lib/minecraft-router")),
    integrationsCloudflareAccountService: once(
        () => import("@/lib/integrations/cloudflare-account-service")
    ),
    integrationsCloudflareApi: once(() => import("@/lib/integrations/cloudflare-api")),
    netPortProbe: once(() => import("@/lib/net/port-probe")),
    networkService: once(() => import("@/lib/network-service")),
    notificationService: once(() => import("@/lib/notification-service")),
    notificationsDispatch: once(() => import("@/lib/notifications/dispatch")),
    webPush: once(() => import("@/lib/notifications/web-push")),
    automationsNotice: once(() => import("@/lib/automations/notice")),
    notificationsPreferences: once(() => import("@/lib/notifications/preferences")),
    rateLimitService: once(() => import("@/lib/rate-limit-service")),
    registry: once(() => import("@/lib/registry")),
    requestBody: once(() => import("@/lib/request-body")),
    requestContext: once(() => import("@/lib/request-context")),
    safeFetch: once(() => import("@/lib/safe-fetch")),
    seasonalService: once(() => import("@/lib/seasonal-service")),
    geoip: once(() => import("@/lib/ip-location")),
    serverMetricsService: once(() => import("@/lib/server-metrics-service")),
    peopleSearch: once(() => import("@/lib/people-search")),
    session: once(() => import("@/lib/session")),
    sessionDirectory: once(() => import("@/lib/session-directory")),
    settingStore: once(() => import("@/lib/setting-store")),
    storageHold: once(() => import("@/lib/storage-moves/hold")),
    storageTarget: once(() => import("@/lib/storage-target")),
    translateEngines: once(() => import("@/lib/translate/server-engines")),
    translateMedia: once(() => import("@/lib/translate/server-media")),
    documentReader: once(() => import("@/lib/documents/reader")),
    wafService: once(() => import("@/lib/waf-service"))
};

export const serverHost = {
    // Who holds a permission now, for an app's alert to the people who can act on it.
    accessHolders: {
        usersWithPermission: later(load.accessHolders, "usersWithPermission")
    },
    // Host API 1.8: the one document reader - a PDF's text layer, what the
    // person's device already read, then Polar's vision model - for the lines
    // of a picture or a PDF, or a receipt's checked fields.
    documents: {
        documentReaderStatus: later(load.documentReader, "documentReaderStatus"),
        readDocument: later(load.documentReader, "readDocument"),
        readReceipt: later(load.documentReader, "readReceipt")
    },
    receiptPrinters: {
        listPrinters: later(load.receiptPrinters, "listPrinters"),
        savePrinter: later(load.receiptPrinters, "savePrinter"),
        removePrinter: later(load.receiptPrinters, "removePrinter"),
        printTicket: later(load.receiptPrinters, "printTicket"),
        openDrawer: later(load.receiptPrinters, "openDrawer"),
        claimDeviceJobs: later(load.receiptDeviceJobs, "claimDeviceJobs"),
        settleDeviceJob: later(load.receiptDeviceJobs, "settleDeviceJob"),
        discoverPrinters: later(load.receiptDiscover, "discoverPrinters")
    },
    // The limit an administrator put on an account inside an app.
    resourceScopes: {
        scopeFor: later(load.resourceScopes, "scopeFor")
    },
    accessGrants: {
        dropGrantsFor: later(load.accessGrants, "dropGrantsFor"),
        sweepOrphanGrants: later(load.accessForget, "sweepOrphanGrants"),
        grantedActions: later(load.accessGrants, "grantedActions"),
        grantedSubjects: later(load.accessGrants, "grantedSubjects"),
        // Host API 1.32: who a subject was shared with, for what an app tells them.
        grantHolders: later(load.accessGrants, "grantHolders"),
        linkReach: later(load.accessGrants, "linkReach"),
        linkReachPaid: later(load.accessGrants, "linkReachPaid"),
        recordGrantUse: later(load.accessGrants, "recordGrantUse"),
        liveGrants: later(load.accessGrants, "liveGrants"),
        reachesAnySubject: later(load.accessGrants, "reachesAnySubject"),
        spendGrant: later(load.accessGrants, "spendGrant"),
        // An organization's thing reached by role or by a grant of that one
        // thing, members and outside collaborators alike (`org-resources.ts`).
        orgResourceAccess: later(load.orgResources, "orgResourceAccess"),
        outsideGrantedIds: later(load.orgResources, "outsideGrantedIds")
    },
    // Somebody's presence card changed because of something an app saw - a
    // player arriving on a server - so the screens drawing them ask again.
    activityLive: {
        announceActivity: later(load.activityLive, "announceActivity")
    },
    // Host API 1.3: an app's own tables, in the schema its migrations made
    // (`app_<id>`), with parameters bound and the search path pinned to it.
    appData: {
        openAppDatabase: later(load.appBundleMigrations, "openAppDatabase")
    },
    // Host API 1.12: the shelf the reader works from (theirs or an
    // organization's) and what their role there holds, for any app that keeps both.
    workspaceScope: {
        currentShelf: later(load.workspaceHost, "currentShelf"),
        orgAccess: later(load.workspaceHost, "orgAccess"),
        activeAccount: later(load.workspaceHost, "activeAccount")
    },
    // Host API 1.12: a credential an app keeps in its own tables, sealed with the
    // master key so a database dump holds nothing usable. The same sealing Cloud
    // servers uses; `open` answers null when the key it was sealed under is gone.
    appSecrets: {
        seal: later(load.cloudServersHost, "sealCloudSecret"),
        open: later(load.cloudServersHost, "openCloudSecret")
    },
    // Host API 1.12: one app reading another's data feed, a contract declared in
    // both manifests (`feeds`); core names neither app. The consumer passes its
    // own id; the provider's permission is checked for the person every read.
    appFeeds: {
        providers: later(load.appFeedsHost, "feedProviders"),
        read: later(load.appFeedsHost, "readFeed")
    },
    // Host API 1.12: Notes as any app links to it - notes by id, a search by
    // title, where one can be written, and writing one - each as far as the
    // account may use Notes itself. The app keeps only the note's id.
    notes: {
        mayUse: later(load.notesHost, "mayUseNotes"),
        byIds: later(load.notesHost, "notesByIds"),
        search: later(load.notesHost, "searchNotes"),
        shelves: later(load.notesHost, "noteShelves"),
        create: later(load.notesHost, "createNote")
    },
    // Host API 1.33: a port of a machine an app runs on one of the reader's servers, on an
    // address of its own. Sharing asks for `deploy.manage`, checked there.
    machinePorts: {
        mayShare: later(load.machinePorts, "mayShare"),
        portsOf: later(load.machinePorts, "portsOf"),
        openPort: later(load.machinePorts, "openPort"),
        closePort: later(load.machinePorts, "closePort"),
        openPorts: later(load.machinePorts, "openPorts"),
        followPort: later(load.machinePorts, "followPort")
    },
    apiSession: {
        apiUser: later(load.apiSession, "apiUser")
    },
    // Host API 1.5: an app's own REST routes answer a Polaris API key, with the
    // same checks /api/v1 runs (the owner's network rules, the key's scopes cut
    // to what the owner holds now) and the call counted on the key's usage.
    apiKeyAuth: {
        authenticateApiKey: later(load.apiKeyAuth, "authenticateApiKey")
    },
    // Something a deck key shows changed - a Calendar timer paused - so that
    // account's decks read it now rather than on their next tick.
    deckLive: {
        deckChanged: later(load.deckLive, "deckChanged")
    },
    appContainerMetrics: {
        readAppContainerMetricsOrNull: later(
            load.appContainerMetrics,
            "readAppContainerMetricsOrNull"
        ),
        readAppContainerRuntime: later(load.appContainerMetrics, "readAppContainerRuntime")
    },
    appsCatalog: {
        catalogApps: appsCatalog.catalogApps,
        envFormatHint: appsCatalog.envFormatHint,
        findApp: appsCatalog.findApp,
        isAllowedEnvValue: appsCatalog.isAllowedEnvValue,
        isGameServerApp: appsCatalog.isGameServerApp,
        normalizeEnvValue: appsCatalog.normalizeEnvValue,
        promptedEnvVars: appsCatalog.promptedEnvVars,
        tunableEnvVars: appsCatalog.tunableEnvVars
    },
    appsInstallAccess: {
        // The same standing `requireGameServer` reads, for a caller with no
        // session - an MCP tool, acting for the user `mcp.actingUser` built.
        gameServerAccess: later(load.appsInstallAccess, "gameServerAccess"),
        gamePermissionsFor: later(load.appsInstallAccess, "gamePermissionsFor"),
        installRef: later(load.appsInstallAccess, "installRef"),
        reachableInstallIds: later(load.appsInstallAccess, "reachableInstallIds"),
        requireGameServer: later(load.appsInstallAccess, "requireGameServer"),
        requireGameServerOwner: later(load.appsInstallAccess, "requireGameServerOwner")
    },
    appsInstallSharing: {
        invitePlayer: later(load.appsInstallSharing, "invitePlayer")
    },
    appsInstallConfig: {
        patchInstallConfig: later(load.appsInstallConfig, "patchInstallConfig"),
        readInstallConfig
    },
    appsInstallDefaults: {
        defaultInstallInput: appsInstallDefaults.defaultInstallInput
    },
    appsInstallPresence: {
        isAppInstalled: later(load.appsInstallPresence, "isAppInstalled")
    },
    appsInstallSecret: {
        installEnvSecret: later(load.appsInstallSecret, "installEnvSecret"),
        installEnvValue: later(load.appsInstallSecret, "installEnvValue"),
        readInstallEnvSecret: later(load.appsInstallSecret, "readInstallEnvSecret")
    },
    appsInstallDuplicate: {
        copyInstallData: later(load.appsInstallDuplicate, "copyInstallData"),
        createInstallCopy: later(load.appsInstallDuplicate, "createInstallCopy"),
        discardInstallCopy: later(load.appsInstallDuplicate, "discardInstallCopy"),
        measureInstallData: later(load.appsInstallDuplicate, "measureInstallData"),
        readInstallCopySource: later(load.appsInstallDuplicate, "readInstallCopySource"),
        verifyInstallCopy: later(load.appsInstallDuplicate, "verifyInstallCopy")
    },
    appsInstallService: {
        installApp: later(load.appsInstallService, "installApp"),
        listInstalledApps: later(load.appsInstallService, "listInstalledApps"),
        uninstallApp: later(load.appsInstallService, "uninstallApp")
    },
    appsPortAdvice: {
        describeBlocksFor: appsPortAdvice.describeBlocksFor,
        describePorts: appsPortAdvice.describePorts,
        gameReachAdvice: appsPortAdvice.gameReachAdvice,
        gameStoppedAdvice: appsPortAdvice.gameStoppedAdvice,
        relayAddress: later(load.backupAccessService, "servingRelayAddress")
    },
    appsPortBlock: {
        describeBlock: appsPortBlock.describeBlock,
        inBlock: appsPortBlock.inBlock
    },
    appsPortBlockStore: {
        getPortBlocks: later(load.appsPortBlockStore, "getPortBlocks"),
        getPortPolicy: later(load.appsPortBlockStore, "getPortPolicy")
    },
    appsPortRegistry: {
        availableHostPort: later(load.appsPortRegistry, "availableHostPort"),
        availableHostPortRun: later(load.appsPortRegistry, "availableHostPortRun"),
        portKey,
        takenHostPorts: later(load.appsPortRegistry, "takenHostPorts")
    },
    appStorage: {
        appStorageView: later(load.appStorage, "appStorageView"),
        chooseAppStorage: later(load.appStorage, "chooseAppStorage"),
        readPolicy: later(load.appStorage, "readPolicy"),
        writePolicy: later(load.appStorage, "writePolicy"),
        gameServersOutOfReach: later(load.appStorage, "gameServersOutOfReach"),
        nasLocations: later(load.appStorage, "nasLocations")
    },
    auditService: {
        recordAudit: later(load.auditService, "recordAudit")
    },
    backupsManage: {
        applyWorldSchedule: later(load.backupsManage, "applyWorldSchedule")
    },
    backupsSchemas: {
        buildSelector: backupsSchemas.buildSelector
    },
    backupsSourcesTypes: {
        SourceUnavailableError: backupsSourcesTypes.SourceUnavailableError,
        shellQuote: backupsSourcesTypes.shellQuote,
        stageDir: backupsSourcesTypes.stageDir,
        stagedFrom: backupsSourcesTypes.stagedFrom
    },
    // What the Calendar app reaches beyond the other apps: the accounts people
    // link for it, a sealed server password, a fetch safe to point at an address
    // somebody configured, the people and teams it shares with and invites, the
    // Tasks work it draws, and mail that carries an invitation.
    calendarHost: {
        accountsByEmail: later(load.calendarHost, "accountsByEmail"),
        assignedTasks: later(load.calendarHost, "assignedTasks"),
        setTaskDone: later(load.calendarHost, "setTaskDone"),
        calendarAccessToken: later(load.calendarHost, "calendarAccessToken"),
        calendarFetch: later(load.calendarHost, "calendarFetch"),
        calendarLinkAvailable: later(load.calendarHost, "calendarLinkAvailable"),
        calendarLinkUrl: later(load.calendarHost, "calendarLinkUrl"),
        createDueTask: later(load.calendarHost, "createDueTask"),
        createMeetingLink: later(load.calendarHost, "createMeetingLink"),
        displayTimeZone: later(load.calendarHost, "displayTimeZone"),
        googleClientProject: later(load.calendarHost, "googleClientProject"),
        listCalendarLinks: later(load.calendarHost, "listCalendarLinks"),
        openCalendarSecret: later(load.calendarHost, "openCalendarSecret"),
        peopleByIds: later(load.calendarHost, "peopleByIds"),
        peopleInReach: later(load.calendarHost, "peopleInReach"),
        publicAvatar: later(load.calendarHost, "publicAvatar"),
        signedInPerson: later(load.calendarHost, "signedInPerson"),
        bookerAllowed: later(load.calendarHost, "bookerAllowed"),
        scheduleTask: later(load.calendarHost, "scheduleTask"),
        sealCalendarSecret: later(load.calendarHost, "sealCalendarSecret"),
        searchPeople: later(load.calendarHost, "searchPeople"),
        sendCalendarEmail: later(load.calendarHost, "sendCalendarEmail"),
        // Text reminders of a booking page, through its owner's SMS sender. The
        // calendar asks for these defensively, so an app newer than the
        // dashboard sends no text rather than failing.
        calendarSmsAvailable: later(load.calendarHost, "calendarSmsAvailable"),
        sendCalendarSms: later(load.calendarHost, "sendCalendarSms"),
        taskListsFor: later(load.calendarHost, "taskListsFor"),
        teamIdsOf: later(load.calendarHost, "teamIdsOf"),
        teamMemberIds: later(load.calendarHost, "teamMemberIds"),
        teamsOf: later(load.calendarHost, "teamsOf")
    },
    // What Cloud servers reaches: its credentials sealed with the master key,
    // and the same enrollment a server added by hand goes through.
    // Host API 1.10: Remote desktops - a computer's password sealed and opened,
    // and the ticket the desktop gateway admits one session with.
    remoteDesktopsHost: {
        mintDesktopTicket: later(load.remoteDesktopsHost, "mintDesktopTicket"),
        openRemoteSecret: later(load.remoteDesktopsHost, "openRemoteSecret"),
        sealRemoteSecret: later(load.remoteDesktopsHost, "sealRemoteSecret"),
        // Host API 1.15: network paths - a path's sign-in sealed, a reachability
        // check through the gateway, a jump host tried before it is saved, and the
        // organizations a person may keep paths for.
        sealPathSecret: later(load.remoteDesktopsHost, "sealPathSecret"),
        probeRemoteDesktop: later(load.remoteDesktopsHost, "probeRemoteDesktop"),
        testSshPath: later(load.remoteDesktopsHost, "testSshPath"),
        networkOrgs: later(load.remoteDesktopsHost, "networkOrgs"),
        // Also 1.15: a tailnet path's connector, started, read and taken down
        // through the host daemon in the full edition.
        tailnetSupport: later(load.remoteDesktopsHost, "tailnetSupport"),
        startTailnetPath: later(load.remoteDesktopsHost, "startTailnetPath"),
        tailnetPathStatus: later(load.remoteDesktopsHost, "tailnetPathStatus"),
        removeTailnetPath: later(load.remoteDesktopsHost, "removeTailnetPath"),
        sealTailnetKey: later(load.remoteDesktopsHost, "sealTailnetKey"),
        // Host API 1.21: remote support - the ticket that admits one end of a
        // session to the relay, and the stored form of a code's rendezvous.
        mintSupportTicket: later(load.remoteDesktopsHost, "mintSupportTicket"),
        hashSupportRendezvous: later(load.remoteDesktopsHost, "hashSupportRendezvous")
    },
    cloudServersHost: {
        cloudConnectionOrgs: later(load.cloudServersHost, "cloudConnectionOrgs"),
        cloudEnrollmentStatus: later(load.cloudServersHost, "cloudEnrollmentStatus"),
        managesCloudOrg: later(load.cloudServersHost, "managesCloudOrg"),
        openCloudEnrollment: later(load.cloudServersHost, "openCloudEnrollment"),
        openCloudSecret: later(load.cloudServersHost, "openCloudSecret"),
        removeCloudHost: later(load.cloudServersHost, "removeCloudHost"),
        sealCloudSecret: later(load.cloudServersHost, "sealCloudSecret")
    },
    // What the CRM reaches beyond the other apps: the shelf the reader works
    // from, what their organization's role lets them do there, and who on it
    // may own a record.
    crmHost: {
        crmCanSendMail: later(load.crmHost, "crmCanSendMail"),
        crmCreateNote: later(load.crmHost, "crmCreateNote"),
        crmDriveFileRef: later(load.crmHost, "crmDriveFileRef"),
        crmDriveFiles: later(load.crmHost, "crmDriveFiles"),
        crmEventsWith: later(load.crmHost, "crmEventsWith"),
        crmMailWith: later(load.crmHost, "crmMailWith"),
        crmSendMail: later(load.crmHost, "crmSendMail"),
        crmChatChannels: later(load.crmHost, "crmChatChannels"),
        crmSendChat: later(load.crmHost, "crmSendChat"),
        crmNoteShelves: later(load.crmHost, "crmNoteShelves"),
        crmNotesByIds: later(load.crmHost, "crmNotesByIds"),
        crmOrgPeople: later(load.crmHost, "crmOrgPeople"),
        crmOrgAccess: later(load.crmHost, "crmOrgAccess"),
        crmOrgPermissions: later(load.crmHost, "crmOrgPermissions"),
        crmOrgRoles: later(load.crmHost, "crmOrgRoles"),
        crmPostJson: later(load.crmHost, "crmPostJson"),
        crmReach: later(load.crmHost, "crmReach"),
        crmRunner: later(load.crmHost, "crmRunner"),
        crmShelf: later(load.crmHost, "crmShelf"),
        createTask: later(load.calendarHost, "createDueTask"),
        peopleByIds: later(load.calendarHost, "peopleByIds"),
        setTaskDone: later(load.calendarHost, "setTaskDone"),
        taskListsFor: later(load.calendarHost, "taskListsFor"),
        tasksByIds: later(load.calendarHost, "tasksByIds")
    },
    // What a game server may be linked to in Chat, and the line it writes into
    // the linked channel when an announcement is repeated there.
    chatLinks: {
        linkableConversations: later(load.chatGameLinks, "linkableConversations"),
        postAppNotice: later(load.chatGameLinks, "postAppNotice"),
        // A link that now shows a sealed conversation in a game, or no longer
        // does: the game bridge joins its group now, or forgets it.
        syncGameBridge: later(load.chatGameBridge, "syncGameBridge")
    },
    // The conversation a game match is talked in.
    chatMatchRooms: {
        openMatchRoom: later(load.chatMatchRoom, "openMatchRoom"),
        addToMatchRoom: later(load.chatMatchRoom, "addToMatchRoom"),
        removeFromMatchRoom: later(load.chatMatchRoom, "removeFromMatchRoom"),
        closeMatchRoom: later(load.chatMatchRoom, "closeMatchRoom")
    },
    chatLive: {
        publishChatChange: later(load.chatLive, "publishChatChange")
    },
    // Who is in a chat group's call, by the rule the chat itself draws it with,
    // and a word when somebody joins or leaves one - what a game server's side
    // panel needs to keep "in call: 2/5" true as it happens.
    chatCalls: {
        subscribeMeetingEvents: later(load.chatMeetingEvents, "subscribeMeetingEvents"),
        voicePresence: later(load.chatMeetings, "voicePresence")
    },
    containerFilesService: {
        readContainerFile: later(load.containerFilesService, "readContainerFile"),
        writeContainerFile: later(load.containerFilesService, "writeContainerFile")
    },
    cronOwners: {
        ownersWithApps: later(load.cronOwners, "ownersWithApps")
    },
    cronPass: {
        passContext: later(load.cronPass, "passContext")
    },
    deployDial: {
        localDialHost: later(load.deployDial, "localDialHost")
    },
    deployHostNetwork: {
        reconcileHostNetwork: later(load.deployHostNetwork, "reconcileHostNetwork"),
        runsOnHostNetwork: later(load.deployHostNetwork, "runsOnHostNetwork")
    },
    deployReleases: {
        currentReleaseRef: later(load.deployReleases, "currentReleaseRef"),
        serviceRef: later(load.deployReleases, "serviceRef")
    },
    deployRuntime: {
        getPorts: later(load.deployRuntime, "getPorts")
    },
    sidecarSwitch: {
        turnOffSidecar: later(load.sidecarSwitch, "turnOffSidecar"),
        turnOffAllowed: later(load.sidecarSwitch, "turnOffAllowed")
    },
    deployService: {
        deployApplication: later(load.deployService, "deployApplication"),
        hostPortForApp,
        readAppRuntimeLog: later(load.deployService, "readAppRuntimeLog"),
        setApplicationRunning: later(load.deployService, "setApplicationRunning")
    },
    terminalService: {
        mintConsoleTicket: later(load.terminalService, "mintConsoleTicket"),
        // Host API 1.12: one program run as root on a registered server, in the terminal.
        mintHostCommandTicket: later(load.terminalService, "mintHostCommandTicket")
    },
    domainDns: {
        provisionHostnameDns: later(load.domainDns, "provisionHostnameDns")
    },
    // The one edge file an app may write, its own, routing hostnames it owns to
    // the dashboard. Emptied by core when the app is uninstalled.
    appEdge: {
        appEdgeOrigin: later(load.appEdge, "appEdgeOrigin"),
        edgeHostnameTaken: later(load.appEdge, "edgeHostnameTaken"),
        writeAppEdge: later(load.appEdge, "writeAppEdge")
    },
    domainService: {
        appBaseUrl: later(load.domainService, "appBaseUrl"),
        getPublicIp: later(load.domainService, "getPublicIp"),
        publicAppUrl: later(load.domainService, "publicAppUrl"),
        requestOrigin: later(load.domainService, "requestOrigin")
    },
    domainZones: {
        getDomainZones: later(load.domainZones, "getDomainZones")
    },
    envVarService: {
        listEnvVars: later(load.envVarService, "listEnvVars"),
        revealEnvVar: later(load.envVarService, "revealEnvVar"),
        setEnvVars: later(load.envVarService, "setEnvVars")
    },
    footageStorage: {
        footageTarget: later(load.footageStorage, "footageTarget")
    },
    hostAddress: {
        getHostLanIp: hostAddress.getHostLanIp,
        isLanAddress: hostAddress.isLanAddress
    },
    // Televisions on the network: found, read, told what to do and paired.
    tvControl: {
        tvFound: later(load.tvControl, "tvFound"),
        tvRead: later(load.tvControl, "tvRead"),
        tvPress: later(load.tvControl, "tvPress"),
        tvLaunch: later(load.tvControl, "tvLaunch"),
        tvText: later(load.tvControl, "tvText"),
        tvVoice: later(load.tvControl, "tvVoice"),
        tvPower: later(load.tvControl, "tvPower"),
        tvWake: later(load.tvControl, "tvWake"),
        tvPairBegin: later(load.tvControl, "tvPairBegin"),
        tvPairEnd: later(load.tvControl, "tvPairEnd"),
        speakerFound: later(load.speakers, "speakerFound"),
        castRead: later(load.speakers, "castRead"),
        castSet: later(load.speakers, "castSet")
    },
    // What plays on the Polaris TV of a television, and what is asked of it.
    tvPlayback: {
        tvsAt: later(load.tvPlaying, "tvsAt"),
        readPlaying: later(load.tvPlaying, "readPlaying"),
        sendPlaybackCommand: later(load.tvPlaying, "sendPlaybackCommand")
    },
    // Discovery probes sent out of the isolated networks Polaris holds a leg on.
    networkLegs: {
        probeLegs: later(load.networkLegs, "probeLegs"),
        legNetworks: later(load.networkLegs, "legNetworks"),
        keepLegNeighbors: later(load.networkLegs, "keepLegNeighbors")
    },
    hostService: {
        getHostConnection: later(load.hostService, "getHostConnection"),
        listHosts: later(load.hostService, "listHosts")
    },
    // An owner's servers a page at a time, searched on the server: what an app
    // picker reads instead of every server the owner has.
    serverOptions: {
        readServerOptions: later(load.serverOptions, "readServerOptions")
    },
    // The host's neighbor table (IP -> hardware address), for an app that is
    // given a device by its MAC and has to find the address it was lent. Empty
    // where it cannot be read (no host daemon, no host-network container).
    hostNetwork: {
        // The host's table plus what the managed routers list, so a device on a
        // network the server holds no leg on is still found by its MAC.
        readNeighborTable: later(load.lanTable, "readLanTable"),
        /** @deprecated The British spelling, kept for apps built before the rename. enigma:allow-british */
        readNeighbourTable: later(load.lanTable, "readLanTable"),
        /** The maker a hardware address belongs to, or null. */
        vendorOf: later(load.lanTable, "vendorOfMac")
    },
    // Which language to write in. An app ships its own catalogs and formats
    // them with `defineCatalogs` from @polaris/core; what it needs from here is
    // who is reading - the request's reader, or any account by id (a linked
    // player, the recipient of a notification). See docs/i18n.md.
    i18nLocaleService: {
        getUserLocale: later(load.i18nLocaleService, "getUserLocale"),
        storedLocale: later(load.i18nLocaleService, "storedLocale"),
        // For somebody with no account to ask - a visitor's legacy booking, an
        // outside organizer: the operator's default language, or the built-in one.
        deploymentLocale: later(load.i18nLocaleService, "deploymentLocale")
    },
    i18nRequest: {
        getLocale: later(load.i18nRequest, "getLocale"),
        getClient: later(load.i18nRequest, "getClient")
    },
    integrationService: {
        getIntegrationSecret: later(load.integrationService, "getIntegrationSecret")
    },
    integrationsCloudflareAccountService: {
        loadCloudflareToken: later(load.integrationsCloudflareAccountService, "loadCloudflareToken")
    },
    integrationsCloudflareApi: {
        deleteDnsRecord: later(load.integrationsCloudflareApi, "deleteDnsRecord"),
        deleteDnsRecordIfPresent: later(load.integrationsCloudflareApi, "deleteDnsRecordIfPresent"),
        findDnsRecords: later(load.integrationsCloudflareApi, "findDnsRecords"),
        listSrvRecordsPage: later(load.integrationsCloudflareApi, "listSrvRecordsPage"),
        resolveZoneForHostname: later(load.integrationsCloudflareApi, "resolveZoneForHostname"),
        upsertSrvRecord: later(load.integrationsCloudflareApi, "upsertSrvRecord")
    },
    // What an app needs to offer tools over MCP (the `mcpTools` hook): a
    // tool typed against its own schema, the refusal a model is shown as
    // written, and the person a call acts for, shaped like a session so the
    // app's own access rules decide. And `defineSearch`, for the providers
    // its `mcpSearch` hook offers `polaris_search` (lib/mcp/search.ts).
    // See docs/installable-apps-plan.md.
    mcp: {
        McpRefusal,
        actingUser: later(load.mcpActingUser, "actingUser"),
        defineTool: defineMcpTool,
        defineSearch: defineMcpSearch
    },
    metricsShared: {
        resolveRange: metricsShared.resolveRange
    },
    mime: {
        imageTypeOfBytes: mime.imageTypeOfBytes
    },
    minecraftRouter: {
        startRouter: later(load.minecraftRouter, "startRouter"),
        stopRouter: later(load.minecraftRouter, "stopRouter"),
        readHostTable: later(load.minecraftRouter, "readHostTable"),
        writeHostTable: later(load.minecraftRouter, "writeHostTable"),
        routerRunningOn: later(load.minecraftRouter, "routerRunningOn"),
        startRouterOn: later(load.minecraftRouter, "startRouterOn"),
        stopRouterOn: later(load.minecraftRouter, "stopRouterOn")
    },
    netPortProbe: {
        probeTcpPort: later(load.netPortProbe, "probeTcpPort"),
        publicProbeHost: later(load.netPortProbe, "publicProbeHost")
    },
    networkService: {
        getLocalEnvironment: later(load.networkService, "getLocalEnvironment"),
        networkPublicIp: later(load.networkService, "networkPublicIp")
    },
    notificationService: {
        createNotification: later(load.notificationService, "createNotification"),
        resolveCondition: later(load.notificationService, "resolveCondition")
    },
    // The invite a player gets in Chat from whoever added them to a server.
    chatGameInvites: {
        sendGamePlayerInvite: later(load.chatGameInvites, "sendGamePlayerInvite")
    },
    notificationsDispatch: {
        notify: later(load.notificationsDispatch, "notify")
    },
    // Host API 1.4: Web Push to subscriptions an app keeps itself - a guest
    // with no account told on their phone that their takeaway is ready.
    webPush: {
        vapidPublicKey: later(load.webPush, "vapidPublicKey"),
        pushToSubscriptions: later(load.webPush, "pushToSubscriptions")
    },
    automationsNotice: {
        deliverAutomationNotice: later(load.automationsNotice, "deliverAutomationNotice")
    },
    notificationsPreferences: {
        ruleFor: later(load.notificationsPreferences, "ruleFor")
    },
    rateLimitService: {
        rateLimit: later(load.rateLimitService, "rateLimit"),
        resetRateLimit: later(load.rateLimitService, "resetRateLimit")
    },
    // Host API 1.36: what a public page of an app needs - mail to strangers, a
    // password in front of it, and webhooks of its own.
    publicMail: {
        available: later(load.publicMail, "available"),
        send: later(load.publicMail, "send")
    },
    publicGate: {
        sign: later(load.publicGate, "sign"),
        verify: later(load.publicGate, "verify")
    },
    pageHooks: {
        list: later(load.pageHooks, "listSubjectHooks"),
        create: later(load.pageHooks, "createSubjectHook"),
        setEnabled: later(load.pageHooks, "setSubjectHookEnabled"),
        remove: later(load.pageHooks, "deleteSubjectHook"),
        removeAll: later(load.pageHooks, "dropSubjectHooks"),
        deliveries: later(load.pageHooks, "listSubjectDeliveries"),
        test: later(load.pageHooks, "testSubjectHook"),
        queue: later(load.pageHooks, "queueSubjectEvent")
    },
    // Host API 1.28: a public route's body, read no further than its own limit.
    requestBody: {
        readCappedBody: later(load.requestBody, "readCappedBody")
    },
    requestContext: {
        clientIp: later(load.requestContext, "clientIp")
    },
    // An address a person typed, fetched with every hop checked for a private
    // address, a timeout and a byte ceiling.
    safeFetch: {
        configuredRequest: later(load.safeFetch, "configuredRequest"),
        follow: later(load.safeFetch, "follow"),
        readCapped: later(load.safeFetch, "readCapped"),
        safeUrl: later(load.safeFetch, "safeUrl")
    },
    seasonalService: {
        seasonsAllowed: later(load.seasonalService, "seasonsAllowed"),
        seasonCalendar: later(load.seasonalService, "seasonCalendar")
    },
    serverMetricsService: {
        getServerMetrics: later(load.serverMetricsService, "getServerMetrics"),
        peekServerMetrics: later(load.serverMetricsService, "peekServerMetrics")
    },
    // An app's own triggers firing runs, a move of its automations, its waits woken.
    automations: {
        announceGameServer: later(load.automationsGameServerEvents, "announceGameServer"),
        announceGameServerEvent: later(load.automationsGameServerEvents, "announceGameServerEvent"),
        anyListening: later(load.automationsAppEvents, "anyListening"),
        emitAppEvent: later(load.automationsAppEvents, "emitAppEvent"),
        // Host API 1.3: an app emits the events its own manifest declared.
        emitOwnAppEvent: later(load.automationsAppEvents, "emitOwnAppEvent"),
        appTriggers: later(load.automations, "appTriggers"),
        automationForLegacy: later(load.automations, "automationForLegacy"),
        automationsForLegacy: later(load.automations, "automationsForLegacy"),
        ensureLegacyOwnerAccess: later(load.automations, "ensureLegacyOwnerAccess"),
        fireAppTrigger: later(load.automations, "fireAppTrigger"),
        importLegacyAutomation: later(load.automations, "importLegacyAutomation"),
        legacySummaries: later(load.automations, "legacySummaries"),
        // Host API 1.27: scenes, automations Places offers as quick actions.
        publishedGraphsForLegacy: later(load.automationsScenes, "publishedGraphsForLegacy"),
        runSceneAutomation: later(load.automationsScenes, "runSceneAutomation"),
        sceneAutomations: later(load.automationsScenes, "sceneAutomations"),
        // Host API 1.29: what could be a scene, and the steps that make it one.
        sceneCandidates: later(load.automationsScenes, "sceneCandidates"),
        changeSceneAutomation: later(load.automationsScenes, "changeSceneAutomation"),
        stopSceneAutomation: later(load.automationsScenes, "stopSceneAutomation"),
        startAppAutomation: later(load.automations, "startAppAutomation"),
        StepError,
        StepRefusal,
        wakeAppWaits: later(load.automations, "wakeAppWaits")
    },
    session: {
        homePathForUser: later(load.session, "homePathForUser"),
        requirePermission: later(load.session, "requirePermission"),
        requirePermissionAny: later(load.session, "requirePermissionAny"),
        requireUser: later(load.session, "requireUser"),
        sessionCan: later(load.session, "sessionCan"),
        sessionCanAny: later(load.session, "sessionCanAny"),
        userHasManage: later(load.session, "userHasManage")
    },
    registry: {
        readTagDigest: later(load.registry, "readTagDigest")
    },
    sessionDirectory: {
        userSessionAddresses: later(load.sessionDirectory, "userSessionAddresses")
    },
    // Naming one account by what was typed, under the same rule as every
    // people search - so no app's "add by email" is an account-existence oracle.
    peopleSearch: {
        resolveNamedAccount: later(load.peopleSearch, "resolveNamedAccount")
    },
    // The country an address is in, for a screen that shows a reference to an
    // address instead of the address.
    geoip: {
        countryForAddress: later(load.geoip, "countryForAddress"),
        // Where an address is, down to the town: the server's own, for the
        // weather when no place in Places has coordinates.
        locate: later(load.geoip, "locate")
    },
    settingStore: {
        getSetting: later(load.settingStore, "getSetting"),
        setSetting: later(load.settingStore, "setSetting")
    },
    // A job that stopped a server to work on its files, so no storage move takes
    // them away meanwhile.
    storageHold: {
        holdStorage: later(load.storageHold, "holdStorage"),
        releaseStorage: later(load.storageHold, "releaseStorage")
    },
    storageTarget: {
        driverForTarget: later(load.storageTarget, "driverForTarget"),
        placeFile: later(load.storageTarget, "placeFile"),
        resolveTargetChoice: later(load.storageTarget, "resolveTargetChoice"),
        safeName: later(load.storageTarget, "safeName"),
        storageTargetOptions: later(load.storageTarget, "storageTargetOptions")
    },
    // The Translate app's server engines: Polar's model and the paid
    // providers, whose keys never reach the app; and what reads a picture or a
    // recording for it, on the models Polar already has.
    translateEngines: {
        openEngineKey: later(load.translateEngines, "openEngineKey"),
        sealEngineKey: later(load.translateEngines, "sealEngineKey"),
        serverDetect: later(load.translateEngines, "serverDetect"),
        serverEngineStatus: later(load.translateEngines, "serverEngineStatus"),
        serverTranslate: later(load.translateEngines, "serverTranslate"),
        serverMediaStatus: later(load.translateMedia, "serverMediaStatus"),
        serverReadImage: later(load.translateMedia, "serverReadImage"),
        serverTranscribe: later(load.translateMedia, "serverTranscribe")
    },
    wafService: {
        resolveWaf: later(load.wafService, "resolveWaf")
    }
};

type ServerHost = typeof serverHost;

declare module "@polaris/app-host" {
    interface AppHost extends ServerHost {}
    interface AppHostTypes {
        AppAutomationsFilter: AppAutomationsFilter;
        ApiKeyPrincipal: ApiKeyPrincipal;
        AppExtension: AppExtension;
        OutsideWeather: OutsideWeather;
        AppLanDevice: AppLanDevice;
        AppTvs: AppTvs;
        AppTelevision: AppTelevision;
        LanAddress: LanAddress;
        AppDeckAction: AppDeckAction;
        AppJob: AppJob;
        AppWidgetDefinition: AppWidgetDefinition;
        AppStepHandler: AppStepHandler;
        AppFeedHandler: AppFeedHandler;
        AppApiRoute: AppApiRoute;
        AppMcpToolHandler: AppMcpToolHandler;
        AppMcpSearchHandler: AppMcpSearchHandler;
        AppMcpResourceHandler: AppMcpResourceHandler;
        AppChatCommandHandler: AppChatCommandHandler;
        AppWidgetView: AppWidgetView;
        AppSlot: AppSlot;
        ConnectionsViewer: ConnectionsViewer;
        AppStorageView: AppStorageView;
        BackupSource: BackupSource;
        CallActivityHost: CallActivityHost;
        CalendarLink: CalendarLink;
        CalendarPerson: CalendarPerson;
        CalendarTask: CalendarTask;
        CalendarTeam: CalendarTeam;
        ChatGameLink: ChatGameLink;
        CloudEnrollment: CloudEnrollment;
        CrmShelf: CrmShelf;
        CrmShelfPerson: CrmShelfPerson;
        DiscoveredTarget: DiscoveredTarget;
        GamePort: GamePort;
        GamePortRow: GamePortRow;
        GamePortsReading: GamePortsReading;
        GamePortsPage: GamePortsPage;
        GamePortsQuery: GamePortsQuery;
        GameReachAdvice: GameReachAdvice;
        InPlaceCopy: InPlaceCopy;
        InstallAccessEntry: InstallAccessEntry;
        InstallAccessView: InstallAccessView;
        InstallConfig: InstallConfig;
        InstallCopyProgress: InstallCopyProgress;
        InstallCopySource: InstallCopySource;
        InstallSeed: InstallSeed;
        InstalledAppSetting: InstalledAppSetting;
        InstalledSlotHost: InstalledSlotHost;
        LinkableConversations: LinkableConversations;
        LiveGrant: LiveGrant;
        McpCaller: McpCaller;
        McpScope: McpScope;
        McpTool: McpTool<never>;
        McpToolResult: McpToolResult;
        McpSearchHit: McpSearchHit;
        McpSearchProvider: McpSearchProvider;
        RelayedChannelMessage: RelayedChannelMessage;
        SealedSecret: SealedSecret;
        SessionUser: SessionUser;
        AppPageHooks: ServerHost["pageHooks"];
        SourceResource: SourceResource;
        StagedArtifact: StagedArtifact;
        StorageChoice: StorageChoice;
        StoragePolicy: StoragePolicy;
        TargetRow: TargetRow;
    }
}

provideAppHost(serverHost);
