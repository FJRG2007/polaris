"use client";

/**
 * What the dashboard offers installable apps in the browser: the shared
 * components, hooks and helpers of its shell. The client half of
 * `lib/app-host/server.ts`, and a contract in the same way.
 *
 * Provided when this module is evaluated, which the dashboard's layout
 * guarantees by rendering `ProvideAppHostUi` above every app's screens - so
 * this module is in the chunk every authenticated page loads, and what it
 * imports is paid for by screens that never draw any of it. A piece that
 * carries a graph of its own is therefore loaded when it is first drawn
 * rather than imported here; the small ones, drawn on most screens, are not
 * worth a chunk of their own.
 *
 * `i18nProvider.useLocale` is the language the page is drawn in. An app ships
 * its own catalogs and formats them with it -
 * `catalogs.translator(hostUi.i18nProvider.useLocale(), "games", hostUi.i18nProvider.useClient())` - see
 * docs/i18n.md.
 */

import { useAppUrl } from "@/components/app-url";
import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import { Skeleton } from "@polaris/ui";
import { provideAppHostUi } from "@polaris/app-host/client";
import {
    canOpenGameTab,
    gameTabHref,
    gameTabLabel,
    isGameTab,
    visibleGameTabs
} from "@/app/(app)/apps/installed/[id]/tabs";
import { runAction } from "@/lib/run-action";
import { soundGain } from "@/lib/notification-sound";
import { anotherClientSounds, thisClientRings } from "@/lib/notifications/sounding-client";
import { GameLogo } from "@/components/game-logo";
import { HeaderPortal } from "@/components/header-portal";
import { relativeTime } from "@/lib/relative-time";
import { IntegrationLogo } from "@/components/logos";
import { TpLinkMark } from "@/components/brand-icons";
import { CopyButton } from "@/components/copy-button";
import { useConfirm } from "@/components/confirm-dialog";
import { usePolarAllowed } from "@/components/polar/polar-allowed";
import { RelativeTime } from "@/components/relative-time";
import { subscribeSharedStream } from "@/lib/shared-stream";
import { ToolbarSwitch } from "@/components/toolbar-switch";
import { useSessionScope } from "@/components/session-scope";
import { useDisplayFormat } from "@/components/display-format";
import { useClient, useLocale } from "@/components/i18n/i18n-provider";
import { useRuntimeLog } from "@/app/(app)/apps/installed/[id]/use-runtime-log";
import { CONSUMPTION_METRICS, PLAYER_METRICS } from "@/components/metrics-specs";
import { dropSnapshots, readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { mergeUnchanged } from "@/lib/structural-merge";
import { refreshAppFavorites } from "@/components/use-app-favorites";
import { useKeptSnapshot, useLiveRead } from "@/components/use-live-resource";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
// Host API 1.2 `offline`: an app's action kept on this device while Polaris
// cannot be reached, and made when it answers.
import {
    attemptAppAction,
    discardAppAction,
    keepAppAction,
    retryAppAction,
    useKeptAppActions
} from "@/lib/offline/app-action-writes";

const FilePickerDialog = dynamic(
    () =>
        import("@/components/file-picker/file-picker-dialog").then(
            (module) => module.FilePickerDialog
        ),
    { ssr: false }
);

/** The QR scanner (camera or picture), drawn inside the dialog that asks for it. */
const QrScanPanel = dynamic(
    () => import("@/components/qr-scan-dialog").then((module) => module.QrScanPanel),
    { ssr: false }
);

/** Invite on a party game's waiting screen. Drawn there only, so fetched there. */
const PartyInviteButton = dynamic(
    () => import("@/components/party-invite-button").then((module) => module.PartyInviteButton),
    { ssr: false }
);

/** The shared ports of a machine an app runs. Drawn in its own tab only. */
const MachinePorts = dynamic(
    () => import("@/components/machine-ports").then((module) => module.MachinePorts),
    { ssr: false }
);

/** "Send to" beside a remote support code. */
const RemoteHelpSendButton = dynamic(
    () =>
        import("@/components/remote-help-send-button").then(
            (module) => module.RemoteHelpSendButton
        ),
    { ssr: false }
);

/** The crop dialog every picture upload goes through: framing, resize, WebP. */
const ImageCropDialog = dynamic(
    () => import("@/components/image-cropper").then((module) => module.ImageCropDialog),
    { ssr: false }
);

/**
 * These two draw words from the automations catalog, and an app draws them on
 * its own routes (Places' automation editor), which no layout of ours hands
 * that catalog to. So each brings it along; where the route already has it
 * (the automations editor) nothing is fetched.
 */
const NoticeDeliveryFields = dynamic(
    () =>
        Promise.all([
            import("@/components/automations/notice-delivery-fields"),
            import("@/components/i18n/client-namespaces")
        ]).then(([module, i18n]) => {
            const Fields = module.NoticeDeliveryFields;
            return function NoticeDeliveryFieldsWithWords(props: ComponentProps<typeof Fields>) {
                return (
                    <i18n.ClientMessages
                        namespaces={["automations"]}
                        fallback={<Skeleton className="h-24 w-full" />}
                    >
                        <Fields {...props} />
                    </i18n.ClientMessages>
                );
            };
        }),
    { ssr: false }
);

/** A text field of an app's automation node that takes `{{ }}` values. */
const RefInput = dynamic(
    () =>
        Promise.all([
            import("@/app/(app)/automations/[id]/references"),
            import("@/components/i18n/client-namespaces")
        ]).then(([module, i18n]) => {
            const Input = module.RefInput;
            return function RefInputWithWords(props: ComponentProps<typeof Input>) {
                return (
                    <i18n.ClientMessages
                        namespaces={["automations"]}
                        fallback={<Skeleton className="h-9 w-full" />}
                    >
                        <Input {...props} />
                    </i18n.ClientMessages>
                );
            };
        }),
    { ssr: false }
);

const ChooseFilesDialog = dynamic(
    () =>
        import("@/components/file-picker/choose-files-dialog").then(
            (module) => module.ChooseFilesDialog
        ),
    { ssr: false }
);

const TransferDialog = dynamic(
    () => import("@/components/transfer/transfer-dialog").then((module) => module.TransferDialog),
    { ssr: false }
);
const ShareDialog = dynamic(
    () => import("@/components/access/share-dialog").then((module) => module.ShareDialog),
    { ssr: false }
);

/** A face: its module brings the presence store, the photo viewer and the
 *  profile styles, which a screen that draws no face should not load. */
const GameInviteDialog = dynamic(
    () =>
        import("@/components/arcade/game-invite-dialog").then((module) => module.GameInviteDialog),
    { ssr: false }
);
/** A game's rooms, on its own page: open one, join by code, its public list. */
const GameRooms = dynamic(
    () => import("@/components/arcade/game-rooms").then((module) => module.GameRooms),
    { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> }
);
/** The ports the game servers answer on, for the app's settings page: the
 *  port policy, the host ranges and the reachability of every server. It reads
 *  the edge and the hosts, which only that page should pay for. */
const GamePortsCard = dynamic(
    () =>
        Promise.all([
            import("@/app/(app)/admin/domains/game-ports-card"),
            import("@/components/i18n/client-namespaces")
        ]).then(([module, i18n]) => {
            const Card = module.GamePortsCard;
            return function GamePortsCardWithWords(props: ComponentProps<typeof Card>) {
                return (
                    <i18n.ClientMessages
                        namespaces={["admin"]}
                        fallback={<Skeleton className="h-48 w-full" />}
                    >
                        <Card {...props} />
                    </i18n.ClientMessages>
                );
            };
        }),
    { ssr: false }
);
/** How many public rooms each game has open, for the library's cards. */
const publicRoomCounts = () =>
    import("@/app/(app)/chat/room-actions").then((module) => module.publicRoomCounts());
const gameInviteAccess = () =>
    import("@/app/(app)/chat/activity-card-actions").then((module) => module.gameInviteAccess());

/** The server pickers read their pages through a server action, which nothing
 *  that merely renders a screen should pay for. */
const ServerPicker = dynamic(
    () => import("@/components/server-picker").then((module) => module.ServerPicker),
    { ssr: false }
);

const ServerMultiPicker = dynamic(
    () => import("@/components/server-picker").then((module) => module.ServerMultiPicker),
    { ssr: false }
);

/** A picker over any list an app's own action answers a page at a time. */
const PagedPicker = dynamic(
    () => import("@/components/paged-picker").then((module) => module.PagedPicker),
    { ssr: false }
) as typeof import("@/components/paged-picker").PagedPicker;

const dropServerOptions = () =>
    import("@/components/server-picker").then((module) => module.dropServerOptions());

const Avatar = dynamic(() => import("@/components/avatar").then((module) => module.Avatar), {
    ssr: false
});

/** The cast button brings its own words: an app draws it where nobody handed them down. */
const CastButton = dynamic(
    () =>
        Promise.all([
            import("@/components/cast/cast-button"),
            import("@/components/i18n/client-namespaces")
        ]).then(([module, i18n]) => {
            const Button = module.CastButton;
            return function CastButtonWithWords(props: ComponentProps<typeof Button>) {
                return (
                    <i18n.ClientMessages namespaces={["cast"]} fallback={null}>
                        <Button {...props} />
                    </i18n.ClientMessages>
                );
            };
        }),
    { ssr: false }
);

/** "Play on a TV" of an app's own screen: the TV list and the remote of what is on it. */
const CastPanel = dynamic(
    () =>
        Promise.all([
            import("@/components/cast/cast-panel"),
            import("@/components/i18n/client-namespaces")
        ]).then(([module, i18n]) => {
            const Panel = module.CastPanel;
            return function CastPanelWithWords(props: ComponentProps<typeof Panel>) {
                return (
                    <i18n.ClientMessages
                        namespaces={["cast"]}
                        fallback={<Skeleton className="h-24 w-full" />}
                    >
                        <Panel {...props} />
                    </i18n.ClientMessages>
                );
            };
        }),
    { ssr: false, loading: () => <Skeleton className="h-24 w-full" /> }
);

const MediaPlayer = dynamic(
    () => import("@/components/media-player").then((module) => module.MediaPlayer),
    { ssr: false }
);

const FramePreview = dynamic(
    () => import("@/components/frame-preview").then((module) => module.FramePreview),
    { ssr: false }
);

/** Its module reaches the mention server actions, which nothing that merely
 *  renders a screen should pay for. */
const AccountInput = dynamic(
    () => import("@/components/account-input").then((module) => module.AccountInput),
    { ssr: false }
);

/** A chart library and a log parser: drawn on a game server's own tabs and
 *  nowhere else an app reaches, so loaded there. The specs a screen hands the
 *  chart are in `metrics-specs`, which is light. Typed as what it wraps, because
 *  `dynamic` would otherwise erase the chart's generic point type. */
const MetricsHistory = dynamic(
    () => import("@/components/metrics-history").then((module) => module.MetricsHistory),
    { ssr: false }
) as typeof import("@/components/metrics-history").MetricsHistory;

/** A line of code painted by the dashboard's highlighter. */
const CodeLine = dynamic(() => import("@/components/json-view").then((module) => module.CodeLine), {
    ssr: false
});

/** A read-only block of code painted by the same highlighter, with its copy button. */
const CodeView = dynamic(() => import("@/components/json-view").then((module) => module.CodeView), {
    ssr: false
});

/** An editable block of code painted by the same highlighter. */
const CodeEditor = dynamic(
    () => import("@/components/json-view").then((module) => module.CodeEditor),
    { ssr: false }
);

const LogViewer = dynamic(
    () => import("@/components/log-viewer").then((module) => module.LogViewer),
    { ssr: false }
);

/** The dashboard's one terminal surface, for a console an app streams into. */
const TerminalView = dynamic(
    () => import("@/app/(app)/apps/deploy/terminal-view").then((module) => module.TerminalView),
    { ssr: false }
);

/** The shared keyboard shortcuts - an app's help and the settings that move its
 *  keys. Opened from a key or a settings page, so loaded there. */
const ShortcutsDialog = dynamic(
    () =>
        import("@/components/shortcuts/shortcuts-dialog").then((module) => module.ShortcutsDialog),
    { ssr: false }
);
const ShortcutSettings = dynamic(
    () =>
        import("@/components/shortcuts/shortcut-settings").then(
            (module) => module.ShortcutSettings
        ),
    { ssr: false }
);

/** A QR encoder, for an app that signs something in by a code scanned with a
 *  phone. Drawn in a connect dialog and nowhere else, so loaded there. */
const QRCodeSVG = dynamic(() => import("qrcode.react").then((module) => module.QRCodeSVG), {
    ssr: false
});

/** The automations list, for an app's screen that shows the automations it made.
 *  Carries the automation actions and core's graph helpers, so loaded there. */
const AutomationsList = dynamic(
    () =>
        import("@/app/(app)/automations/embedded-list").then(
            (module) => module.EmbeddedAutomationsList
        ),
    { ssr: false }
);

/** "Share screen" and "Show a file" on one TV of an app, which carries the cast
 *  remote and the file picker, so loaded where a TV's panel draws it. */
const PlaceTvShow = dynamic(
    () => import("@/components/cast/place-tv-show").then((module) => module.PlaceTvShow),
    { ssr: false }
);

/** The Polaris key on the remote of one TV of an app, drawn only where Polaris TV runs. */
const PlaceTvOpen = dynamic(
    () => import("@/components/cast/place-tv-open").then((module) => module.PlaceTvOpen),
    { ssr: false }
);

/** Server actions, loaded when first called rather than bundled with every page. */
type AccessActions = typeof import("@/app/(app)/apps/installed/[id]/access-actions");
const accessActions = () => import("@/app/(app)/apps/installed/[id]/access-actions");
const installAccessAction = (...args: Parameters<AccessActions["installAccessAction"]>) =>
    accessActions().then((module) => module.installAccessAction(...args));
const revokeInstallAccessAction = (
    ...args: Parameters<AccessActions["revokeInstallAccessAction"]>
) => accessActions().then((module) => module.revokeInstallAccessAction(...args));
const shareInstallAction = (...args: Parameters<AccessActions["shareInstallAction"]>) =>
    accessActions().then((module) => module.shareInstallAction(...args));

// The chat's graph is large and drawn on few screens.
const ChatThread = dynamic(
    () => import("@/app/(app)/chat/chat-thread").then((mod) => mod.ChatThread),
    { ssr: false, loading: () => <Skeleton className="h-full w-full" /> }
);
const SeatChat = dynamic(() => import("@/app/(app)/chat/seat-chat").then((mod) => mod.SeatChat), {
    ssr: false,
    loading: () => <Skeleton className="h-full w-full" />
});

export const clientHost = {
    accessShareDialog: { ShareDialog },
    transferDialog: { TransferDialog },
    accountInput: { AccountInput },
    adminGamePorts: { GamePortsCard },
    arcadeInvite: { GameInviteDialog, gameInviteAccess },
    arcadeRooms: { GameRooms, publicRoomCounts },
    appAppsInstalledIdAccessActions: {
        installAccessAction,
        revokeInstallAccessAction,
        shareInstallAction
    },
    appAppsInstalledIdTabs: {
        canOpenGameTab,
        gameTabHref,
        gameTabLabel,
        isGameTab,
        visibleGameTabs
    },
    appAppsInstalledIdUseRuntimeLog: { useRuntimeLog },
    appFavorites: { refreshAppFavorites },
    automationsList: { AutomationsList },
    automationsReferences: { RefInput },
    automationsNotice: { NoticeDeliveryFields },
    avatar: { Avatar },
    chatThread: { ChatThread, SeatChat },
    brandIcons: { TpLinkMark },
    confirmDialog: { useConfirm },
    copyButton: { CopyButton },
    displayFormat: { useDisplayFormat },
    filePicker: { ChooseFilesDialog, FilePickerDialog, useChooseFiles },
    gameLogo: { GameLogo },
    headerPortal: { HeaderPortal },
    i18nProvider: { useClient, useLocale },
    imageCropper: { ImageCropDialog },
    jsonView: { CodeLine, CodeView, CodeEditor },
    logViewer: { LogViewer },
    terminalView: { TerminalView },
    logos: { IntegrationLogo },
    mediaPlayer: { FramePreview, MediaPlayer },
    castButton: { CastButton },
    castPanel: { CastPanel },
    notificationSound: { soundGain },
    soundingClient: { anotherClientSounds, thisClientRings },
    offline: {
        attempt: attemptAppAction,
        keep: keepAppAction,
        useKept: useKeptAppActions,
        retry: retryAppAction,
        discard: discardAppAction
    },
    pagedPicker: { PagedPicker },
    partyInvite: { PartyInviteButton },
    remoteHelp: { RemoteHelpSendButton },
    machinePorts: { MachinePorts },
    polar: { usePolarAllowed },
    qrCode: { QRCodeSVG },
    qrScan: { QrScanPanel },
    appUrl: { useAppUrl },
    metricsHistory: { CONSUMPTION_METRICS, MetricsHistory, PLAYER_METRICS },
    relativeTime: { RelativeTime, relativeTime },
    runAction: { runAction },
    serverPicker: { dropServerOptions, ServerMultiPicker, ServerPicker },
    sessionScope: { useSessionScope },
    sharedStream: { subscribeSharedStream },
    shortcuts: { ShortcutSettings, ShortcutsDialog },
    liveRead: { useKeptSnapshot, useLiveRead },
    snapshotCache: { dropSnapshots, readSnapshot, writeSnapshot },
    structuralMerge: { mergeUnchanged },
    toolbarSwitch: { ToolbarSwitch },
    tvShow: { PlaceTvShow, PlaceTvOpen }
};

type ClientHost = typeof clientHost;

declare module "@polaris/app-host/client" {
    interface AppHostUi extends ClientHost {}
}

provideAppHostUi(clientHost);

/** Rendered by the layout so this module is loaded before any app's screen. */
export function ProvideAppHostUi(): null {
    return null;
}
