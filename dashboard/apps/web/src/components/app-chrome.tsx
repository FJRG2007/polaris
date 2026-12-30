/**
 * The signed-in frame: the top bar, the app switcher, the rail and everything
 * that has to exist above every screen - the held call, incoming calls, message
 * toasts, the notification feed, presence, display preferences.
 *
 * A component rather than the layout itself because one page outside the
 * authenticated group needs the very same frame: a public profile, which is
 * readable without an account but must not look like a different product to
 * somebody who has one. A layout cannot be borrowed by a route that is not
 * under it, so the frame is a component and the layout is four lines.
 *
 * Everything here reads from the identity it is handed. It never resolves a
 * session of its own, so the two callers keep their own answers to what happens
 * when there is not one: the group redirects, the profile draws the public bar.
 */

import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { AppNav } from "@/components/app-nav";
import { FavoriteAppsProvider } from "@/components/favorite-apps";
import { NO_LAUNCHER_PREFS } from "@/lib/app-launcher";
import { getLauncherPrefs } from "@/lib/app-launcher-service";
import { getAppLocks } from "@/lib/app-lock-service";
import { AppLocksProvider } from "@/components/app-locks";
import { AppMutesProvider } from "@/components/app-mutes";
import { getNotificationHolds } from "@/lib/notifications/preferences";
import { getShortcutOverrides } from "@/lib/shortcuts-service";
import { appBaseUrl } from "@/lib/domain-service";
import { getCapabilities } from "@polaris/config";
import {
    deniedSectionLimits,
    heldSectionPermissions,
    installedSectionApps,
    reachableAppNav
} from "@/lib/app-access";
import { AppSidebar } from "@/components/app-sidebar";
import { RailNavProvider, type RailNavSeed } from "@/components/rail-nav-seed";
import { installedAppIdForPath, orgSlugForPath } from "@/lib/apps";
import { installedNavFor } from "@/lib/apps/installed-nav";
import { orgNavFor } from "@/lib/orgs/org-nav";
import { headers } from "next/headers";
import { AppUrlProvider } from "@/components/app-url";
import { CallHolder } from "@/components/call-holder";
import { accessFor, type SessionUser } from "@/lib/session";
import { AccountMenu } from "@/components/account-menu";
import { PhoneTabBar } from "@/components/phone-tabs";
import { PhoneTabsProvider } from "@/components/phone-tabs-owner";
import { DeniedNotice } from "@/components/denied-notice";
import { AccessWatcher } from "@/components/access-watcher";
import { Messages } from "@/components/i18n/messages";
import { LocaleWatcher } from "@/components/i18n/locale-watcher";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { ownStatus, presenceChoiceOf } from "@/lib/presence-service";
import { ViewAsBanner } from "@/components/view-as-banner";
import { ViewAsSync } from "@/components/view-as-sync";
import { viewKeyOf } from "@/lib/view-key";
import { YearBanner } from "@/components/year-recap/year-banner";
import { DiskAlertBanner } from "@/components/disk-alert-banner";
import { DiskHealthBanner } from "@/components/disk-health-banner";
import { LanAddressBanner } from "@/components/lan-address-banner";
import { PublicIpDomainBanner } from "@/components/public-ip-domain-banner";
import { AnnouncementBanners } from "@/components/announcements/announcement-banners";
import { PageNotices } from "@/components/page-notices";
import { AppNavDrawer } from "@/components/app-nav-drawer";
import { GuidedTours } from "@/components/tours/guided-tours";
import { ScopeSwitcher } from "@/components/scope-switcher";
import { IncomingCalls } from "@/components/incoming-calls";
import { GameInviteToasts } from "@/components/game-invite-toasts";
import { CallElsewhere } from "@/app/(app)/chat/call-elsewhere";
import { MessageToasts } from "@/components/message-toasts";
import { TransfersView } from "@/components/transfers/transfers-view";
import { CommandPalette } from "@/components/command-palette";
import { SelectionMenu } from "@/components/selection-menu";
import { PolarAside, PolarProvider, PolarToggle } from "@/components/polar/polar-state";
import { polarAccessFor } from "@/lib/polar/access";
import { PresenceProvider } from "@/components/presence-store";
import { ProfileStyleProvider } from "@/components/profile-style-store";
import { listNotifications } from "@/lib/notification-service";
import { UpdateIndicator } from "@/components/update-indicator";
import { SessionScopeProvider } from "@/components/session-scope";
import { ShelfScopeProvider } from "@/components/shelf-scope";
import { NotificationBell } from "@/components/notification-bell";
import { HeaderCastButton } from "@/components/cast/header-cast-button";
import { DesktopUpdateButton } from "@/components/desktop-update-button";
import { headerSlots, textTranslator } from "@/lib/app-extensions/registry";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import { openShelfFor, resolveScope, scopeChoices } from "@/lib/workspace-scope";
import { RouteSkeletonCapture } from "@/components/route-skeleton";
import { DisplayFormatProvider } from "@/components/display-format";
import { VisitRecorder } from "@/components/overview/visit-recorder";
import {
    AppShell,
    PHONE_TABS_HIDE,
    CapabilityProvider,
    KeyNamesProvider,
    OverlayPortal,
    PolarisMark,
    ShortcutsProvider,
    ToastProvider
} from "@polaris/ui";
import { NO_SHORTCUT_OVERRIDES } from "@polaris/core";
import { TimeZoneReporter } from "@/components/time-zone-reporter";
import { ServiceWorkerRegistration } from "@/components/installed-app";
import { getReportedTimeZone, resolveDisplayPreferencesFor } from "@/lib/display-prefs-service";
import { PresenceReporter } from "@/components/notifications/presence-reporter";
import { DesktopGameReporter } from "@/components/desktop-game-reporter";
import { DesktopMusicReporter } from "@/components/desktop-music-reporter";
import { DesktopPluginsOpener } from "@/components/desktop-plugins-opener";
import { DesktopAppSettingsListener } from "@/components/desktop-app-settings-listener";
import { ChatUnreadProvider } from "@/components/chat-unread";
import { MailUnreadProvider } from "@/components/mail-unread";
import { AppUnreadDriftProvider } from "@/components/app-unread";
import { adminWaiting as countAdminWaiting } from "@/lib/admin-waiting";
import { AdminWaitingProvider, NO_ADMIN_WAITING } from "@/components/admin-waiting";
import { NotificationFavicon } from "@/components/notifications/notification-favicon";
import { SoundVolumeSeed } from "@/components/sound-volume-seed";
import { getSoundVolume } from "@/lib/notifications/sound-volume-service";
import { DEFAULT_SOUND_VOLUME } from "@/lib/notifications/sound-volume";
import { buildStamp } from "@/lib/build-stamp";
import { DEFAULT_NEW_YEAR_DESIGN, DEFAULT_SEASON_CALENDAR, SEASONAL_DEFAULTS } from "@polaris/core";
import { seasonPreviewFor } from "@/lib/seasonal-preview";
import {
    countdownHiddenBy,
    getSeasonalChoice,
    newYearChipAllowed,
    newYearDesign,
    newYearSeenBy,
    seasonCalendar,
    seasonsAllowed
} from "@/lib/seasonal-service";
import { SeasonalBadge, SeasonalFrame } from "@/components/seasonal/seasonal-frame";
import { NewYearMomentLayer } from "@/components/seasonal/new-year-moment";
import { NewYearChip } from "@/components/seasonal/new-year-chip";
import { NewBuildBanner } from "@/components/new-build-banner";
import { OpenInApp } from "@/components/open-in-app";
import { SnapshotBuild } from "@/components/snapshot-build";
import { NotificationsProvider } from "@/components/notifications/notifications-provider";
import { shelfKey } from "@/lib/shelf";
import { deliverEverywhere } from "@/lib/chat/delivered";
import {
    chatWaitingOnShelf,
    mailWaitingOnShelf,
    NO_CHAT_WAITING,
    NO_MAIL_WAITING
} from "@/lib/shelf-counts";

/**
 * The capability snapshot is handed to the client provider so features degrade
 * correctly for the running edition. The notification feed is seeded here too,
 * so the bell badge is right on the first paint rather than after the live
 * stream connects, and the user's display preferences are resolved once here
 * rather than per screen. The same goes for the address Polaris is reachable at:
 * every screen that hands out a link builds it on the configured domain instead
 * of the hostname of the tab. Where the reader has been is noted here as well,
 * once for the whole shell, so a screen added anywhere turns up on their
 * Overview without doing anything.
 */
export async function AppChrome({ user, children }: { user: SessionUser; children: ReactNode }) {
    const capabilities = getCapabilities();
    const nav = reachableAppNav(accessFor(user));
    // Seeded here rather than fetched by the provider, so the badge on the tab
    // icon is right on the first paint instead of appearing a second into the
    // page - which reads as a message that has just arrived when it has been
    // waiting since yesterday. Only for somebody who has Chat: the count is
    // zero for everybody else and asking would be a query per page load.
    // Both for the open shelf, as the apps list it - see `shelf-counts`.
    //
    // Chained on the apps rather than awaited after everything else, so the
    // three counts run beside the rest of the frame instead of one after another
    // at the end of it.
    const chatWaiting = nav.then((apps) =>
        apps.ids.includes("chat")
            ? chatWaitingOnShelf(user.id).catch(() => NO_CHAT_WAITING)
            : NO_CHAT_WAITING
    );
    // Polaris is open on a device of theirs, so what is waiting in their
    // conversations has reached it: the second tick under each sender's message.
    // Not awaited - nothing on this page depends on it, and it never throws.
    void nav.then((apps) => (apps.ids.includes("chat") ? deliverEverywhere(user.id) : undefined));
    // The same, for mail. A person who spends the day in Deploy is told a
    // message arrived by the same badge that tells them about a chat.
    const mailWaiting = nav.then((apps) =>
        apps.ids.includes("mail")
            ? mailWaitingOnShelf(user.id).catch(() => NO_MAIL_WAITING)
            : NO_MAIL_WAITING
    );
    // And the same for Management. Only for an administrator: nobody else can
    // act on any of it, so for everybody else the honest count is nothing and
    // asking would be two queries per page load for a badge that cannot appear.
    const adminCount = user.isAdmin
        ? countAdminWaiting(user.id).catch(() => NO_ADMIN_WAITING)
        : NO_ADMIN_WAITING;
    // The reader's language, which is not necessarily the account being shown:
    // an administrator viewing as somebody reads the frame in their own.
    // The rail inside an installed app or an organization, for the path this load
    // is for, so it is in the first paint with the screen rather than asked for
    // once the screen is up. Beside everything else, never failing the frame:
    // without it the rail draws the app's own list, as it always could.
    const railSeed: Promise<RailNavSeed> = railSeedFor(user).catch(() => ({}));
    const [locale, t, tk] = await Promise.all([
        getLocale(),
        getTranslations("nav"),
        getTranslations("shortcuts")
    ]);
    // What this reader's keyboard calls its named keys, for every printed shortcut.
    const keyNames = {
        delete: tk("keys.delete"),
        backspace: tk("keys.backspace"),
        enter: tk("keys.enter"),
        escape: tk("keys.escape"),
        space: tk("keys.space")
    };
    const [
        notifications,
        display,
        reportedZone,
        baseUrl,
        apps,
        held,
        installed,
        limited,
        scope,
        organizations,
        presence,
        status,
        soundVolume,
        launcherPrefs,
        appLocks,
        appMutes,
        shortcuts,
        chatUnread,
        mailUnread,
        adminWaiting,
        seasonsOn,
        seasonal,
        calendar,
        newYear,
        newYearSeen,
        countdownChip,
        countdownHidden,
        seasonPreview,
        polarAccess,
        rail
    ] = await Promise.all([
        // The open shelf's, as the bell shows them - see `lib/shelf`.
        openShelfFor(user.id).then((shelf) => listNotifications(user.id, shelf)),
        resolveDisplayPreferencesFor(user.id, locale),
        // What this account's browser last said. Read beside the preferences
        // it resolves - the same memoized row - so the reporter below stays
        // quiet on every load after the first.
        getReportedTimeZone(user.id),
        appBaseUrl(),
        nav,
        heldSectionPermissions(accessFor(user)),
        installedSectionApps(accessFor(user)),
        deniedSectionLimits(accessFor(user)),
        resolveScope(user.id),
        scopeChoices(user.id),
        presenceChoiceOf(user.id),
        ownStatus(user.id),
        // A sound at the wrong volume is not worth failing the page over.
        getSoundVolume(user.id).catch(() => DEFAULT_SOUND_VOLUME),
        // The favorites and the order of the app menu. Never worth a failed page.
        getLauncherPrefs(user.id).catch(() => NO_LAUNCHER_PREFS),
        // The apps kept behind the PIN. Never worth a failed page: the server
        // guard is what keeps them shut, the menu only offers the switch.
        getAppLocks(user.viewingAs?.actorId ?? user.id).catch(() => ({
            locked: [],
            hasPin: false,
            pinLength: null
        })),
        // The apps muted from the app menu. Never worth a failed page: dispatch
        // is what holds the alerts back, the menu only offers the switch.
        getNotificationHolds(user.id).catch(() => ({ mutes: {}, schedules: {} })),
        // The keys this account moved. The defaults are a working keyboard.
        getShortcutOverrides(user.id).catch(() => NO_SHORTCUT_OVERRIDES),
        chatWaiting,
        mailWaiting,
        adminCount,
        // A decoration is never worth a failed page: off, rather than an error.
        seasonsAllowed().catch(() => false),
        getSeasonalChoice(user.id).catch(() => SEASONAL_DEFAULTS),
        seasonCalendar().catch(() => DEFAULT_SEASON_CALENDAR),
        newYearDesign().catch(() => DEFAULT_NEW_YEAR_DESIGN),
        // Unread, it is as if greeted: better none than one that comes back.
        newYearSeenBy(user.id).catch(() => Number.MAX_SAFE_INTEGER),
        newYearChipAllowed().catch(() => false),
        countdownHiddenBy(user.id).catch(() => 0),
        // An admin trying a season on, on this session only (see the Settings list).
        user.isAdmin ? seasonPreviewFor(user.sessionId).catch(() => null) : null,
        // The same check every Polar route makes, so the header follows it.
        polarAccessFor(user.id),
        railSeed
    ]);
    const build = buildStamp();
    // What the apps this person reaches draw beside the bell - Calendar's
    // running timers. Read from the extensions in memory: no query.
    const appHeader = headerSlots(apps.ids);
    // Translate, where the reader has it: the selection menu and Chat offer it
    // through this. Null, and none of their Translate entries are drawn.
    const translator = textTranslator(apps.ids);

    const frame = (
        <CapabilityProvider capabilities={capabilities}>
            {/* First in the tree on purpose: it tells the kept-reads store which
                build this document is, and the screens below ask that store while
                they render. A tab that lived across an update still holds the
                previous build's payloads, and painting one of those into today's
                component is a crash on the first paint rather than a failed
                request. */}
            <SnapshotBuild build={build} />
            <RailNavProvider seed={rail}>
                <AppUrlProvider baseUrl={baseUrl}>
                    {/* Which shelf is open, as a value every screen that fetches its
                    own data can depend on. Without it the switch changed what
                    the server rendered and nothing else - see `shelf-scope`. */}
                    <ShelfScopeProvider shelf={shelfKey(scope.org?.id ?? null)}>
                        <DisplayFormatProvider preferences={display}>
                            <SessionScopeProvider userId={user.id} name={user.name}>
                                <ChatUnreadProvider
                                    initial={chatUnread}
                                    enabled={apps.ids.includes("chat")}
                                >
                                    <MailUnreadProvider
                                        initial={mailUnread}
                                        enabled={apps.ids.includes("mail")}
                                    >
                                        <AdminWaitingProvider
                                            initial={adminWaiting}
                                            enabled={user.isAdmin}
                                        >
                                            <AppUnreadDriftProvider>
                                                <NotificationsProvider initial={notifications}>
                                                    <ToastProvider>
                                                        <SelectionMenu translator={translator}>
                                                            {/* The favorites, shared by the app menu
                                        and the Overview's rail so a star in one moves
                                        the other. Inside the toasts, which is how a
                                        refused save says so. */}
                                                            <FavoriteAppsProvider
                                                                initial={launcherPrefs.favorites}
                                                                initialOrder={launcherPrefs.order}
                                                                initialHome={launcherPrefs.home}
                                                                initialPhoneTabs={
                                                                    launcherPrefs.phoneTabs
                                                                }
                                                            >
                                                                <AppLocksProvider
                                                                    initial={appLocks.locked}
                                                                    hasPin={appLocks.hasPin}
                                                                >
                                                                    <AppMutesProvider
                                                                        initial={appMutes}
                                                                    >
                                                                        <ShortcutsProvider
                                                                            overrides={shortcuts}
                                                                        >
                                                                            <KeyNamesProvider
                                                                                names={keyNames}
                                                                            >
                                                                                {/* Where everybody on screen is, asked once for
                                        the page rather than once per face. Above
                                        everything, because faces are drawn on every
                                        screen there is. */}
                                                                                <PresenceProvider>
                                                                                    {/* And what everybody has chosen to
                                        look like, asked the same way and kept for
                                        the session: a decoration is a decision
                                        rather than a state, so it does not go
                                        stale between requests. */}
                                                                                    <ProfileStyleProvider>
                                                                                        {/* The call is held above every screen rather
                                        than by the conversation that started it, so
                                        walking off to look something up shrinks it
                                        into a bar instead of hanging up. */}
                                                                                        <CallHolder
                                                                                            viewerId={
                                                                                                user.id
                                                                                            }
                                                                                            hasChat={apps.ids.includes(
                                                                                                "chat"
                                                                                            )}
                                                                                        >
                                                                                            <SoundVolumeSeed
                                                                                                volume={
                                                                                                    soundVolume
                                                                                                }
                                                                                            />
                                                                                            {/* An app granted or taken back is a
                                        switcher that lies until the page is drawn
                                        again, and nobody reloads a page they were
                                        never told had changed. */}
                                                                                            <AccessWatcher />
                                                                                            {/* And the account's language, on the same
                                        stream: changed in one tab, every tab redraws
                                        in it. */}
                                                                                            <LocaleWatcher />
                                                                                            <PresenceReporter />
                                                                                            <DesktopGameReporter />
                                                                                            <DesktopMusicReporter />
                                                                                            <DesktopPluginsOpener />
                                                                                            <DesktopAppSettingsListener />
                                                                                            <TimeZoneReporter
                                                                                                reported={
                                                                                                    reportedZone
                                                                                                }
                                                                                            />
                                                                                            <ServiceWorkerRegistration />
                                                                                            <VisitRecorder />
                                                                                            <GuidedTours
                                                                                                userId={
                                                                                                    user.id
                                                                                                }
                                                                                                isAdmin={
                                                                                                    user.isAdmin
                                                                                                }
                                                                                                appIds={
                                                                                                    apps.ids
                                                                                                }
                                                                                                held={
                                                                                                    held
                                                                                                }
                                                                                                installed={
                                                                                                    installed
                                                                                                }
                                                                                                limited={limited}
                                                                                                canOffer={
                                                                                                    !user.viewingAs
                                                                                                }
                                                                                            />
                                                                                            {/* The bottom corner, laid out once. Each of these
                                        used to pin itself there, so an update landing
                                        while the phone was ringing drew one card on top
                                        of the other. They stack instead, urgent nearest
                                        the corner, and the column takes no clicks of its
                                        own - only the cards in it do. */}
                                                                                            <OverlayPortal>
                                                                                                <div className="pointer-events-none fixed bottom-[calc(1rem+var(--safe-bottom))] end-[calc(1rem+var(--safe-end))] z-[200] flex flex-col items-end gap-2">
                                                                                                    {/* An update landing under an open tab, said out
                                            loud before a click is refused by a server that
                                            no longer knows this bundle. */}
                                                                                                    <OpenInApp />
                                                                                                    <NewBuildBanner
                                                                                                        served={
                                                                                                            build
                                                                                                        }
                                                                                                    />
                                                                                                    {/* Out here rather than inside Chat: a call you only
                                            hear about while looking at the conversation it
                                            is in is a notice, not a call. Only for somebody
                                            who has Chat at all - the stream it listens on
                                            refuses anybody else. */}
                                                                                                    {apps.ids.includes(
                                                                                                        "chat"
                                                                                                    ) ? (
                                                                                                        <>
                                                                                                            <IncomingCalls
                                                                                                                viewerId={
                                                                                                                    user.id
                                                                                                                }
                                                                                                            />
                                                                                                            <GameInviteToasts />
                                                                                                        </>
                                                                                                    ) : null}
                                                                                                    {/* Beside the ringing card and never at the same
                                            time as one: a call you are already in
                                            somewhere is not a call coming in. */}
                                                                                                    {apps.ids.includes(
                                                                                                        "chat"
                                                                                                    ) ? (
                                                                                                        <CallElsewhere />
                                                                                                    ) : null}
                                                                                                </div>
                                                                                            </OverlayPortal>
                                                                                            {/* Messages announce themselves in the corner and
                                        are then gone. Never through the bell: that is a
                                        record of things to come back to, and a chat
                                        message would bury the four that are. */}
                                                                                            {apps.ids.includes(
                                                                                                "chat"
                                                                                            ) ? (
                                                                                                <MessageToasts />
                                                                                            ) : null}
                                                                                            {/* Files going up and coming down, from every screen
                                        at once. Out here because a transfer outlives
                                        the screen it was started from: somebody who
                                        sends a recording and then goes to read their
                                        mail has not canceled anything. */}
                                                                                            <TransfersView />
                                                                                            <SeasonalFrame
                                                                                                allowed={
                                                                                                    seasonsOn
                                                                                                }
                                                                                                mutedPacks={
                                                                                                    seasonal.mutedPacks
                                                                                                }
                                                                                                calendar={
                                                                                                    calendar
                                                                                                }
                                                                                                preview={
                                                                                                    seasonPreview
                                                                                                }
                                                                                            >
                                                                                                {/* Inside the frame: the tab icon wears the season's accessory. */}
                                                                                                <NotificationFavicon />
                                                                                                <PhoneTabsProvider>
                                                                                                    <AppShell
                                                                                                        mark={
                                                                                                            <Link
                                                                                                                href="/home"
                                                                                                                aria-label={t(
                                                                                                                    "shell.overview"
                                                                                                                )}
                                                                                                                className="hidden shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring tb-sm:block"
                                                                                                            >
                                                                                                                <span className="flex items-center gap-1.5">
                                                                                                                    <PolarisMark nameClassName="hidden tb-sm:inline" />
                                                                                                                    <SeasonalBadge />
                                                                                                                </span>
                                                                                                            </Link>
                                                                                                        }
                                                                                                        switcher={
                                                                                                            <>
                                                                                                                <AppNav
                                                                                                                    appIds={
                                                                                                                        apps.ids
                                                                                                                    }
                                                                                                                    guestAppIds={
                                                                                                                        apps.guestIds
                                                                                                                    }
                                                                                                                    otherwiseAppIds={
                                                                                                                        apps.otherwiseIds
                                                                                                                    }
                                                                                                                    marketplace={apps.ids.includes(
                                                                                                                        "apps"
                                                                                                                    )}
                                                                                                                />
                                                                                                                <ScopeSwitcher
                                                                                                                    personalName={
                                                                                                                        user.name
                                                                                                                    }
                                                                                                                    organizations={
                                                                                                                        organizations
                                                                                                                    }
                                                                                                                    current={
                                                                                                                        scope.org
                                                                                                                    }
                                                                                                                />
                                                                                                            </>
                                                                                                        }
                                                                                                        navButton={
                                                                                                            <AppNavDrawer
                                                                                                                appIds={
                                                                                                                    apps.ids
                                                                                                                }
                                                                                                                held={
                                                                                                                    held
                                                                                                                }
                                                                                                                installed={
                                                                                                                    installed
                                                                                                                }
                                                                                                                limited={limited}
                                                                                                                isAdmin={
                                                                                                                    user.isAdmin
                                                                                                                }
                                                                                                            />
                                                                                                        }
                                                                                                        search={
                                                                                                            <CommandPalette
                                                                                                                isAdmin={
                                                                                                                    user.isAdmin
                                                                                                                }
                                                                                                                appIds={
                                                                                                                    apps.ids
                                                                                                                }
                                                                                                                held={
                                                                                                                    held
                                                                                                                }
                                                                                                                installed={
                                                                                                                    installed
                                                                                                                }
                                                                                                                limited={limited}
                                                                                                            />
                                                                                                        }
                                                                                                        bottomBar={
                                                                                                            <PhoneTabBar
                                                                                                                person={{
                                                                                                                    id: user.id,
                                                                                                                    name: user.name
                                                                                                                }}
                                                                                                                appIds={
                                                                                                                    apps.ids
                                                                                                                }
                                                                                                                guestAppIds={
                                                                                                                    apps.guestIds
                                                                                                                }
                                                                                                                otherwiseAppIds={
                                                                                                                    apps.otherwiseIds
                                                                                                                }
                                                                                                            />
                                                                                                        }
                                                                                                        aside={
                                                                                                            <PolarAside />
                                                                                                        }
                                                                                                        sidebar={
                                                                                                            <AppSidebar
                                                                                                                appIds={
                                                                                                                    apps.ids
                                                                                                                }
                                                                                                                held={
                                                                                                                    held
                                                                                                                }
                                                                                                                installed={
                                                                                                                    installed
                                                                                                                }
                                                                                                                limited={limited}
                                                                                                                isAdmin={
                                                                                                                    user.isAdmin
                                                                                                                }
                                                                                                            />
                                                                                                        }
                                                                                                        account={
                                                                                                            <>
                                                                                                                {user.isAdmin ? (
                                                                                                                    <UpdateIndicator />
                                                                                                                ) : null}
                                                                                                                {appHeader.map(
                                                                                                                    (
                                                                                                                        slot
                                                                                                                    ) => (
                                                                                                                        <AppSlotView
                                                                                                                            key={`${slot.app}:${slot.kind}`}
                                                                                                                            slot={
                                                                                                                                slot
                                                                                                                            }
                                                                                                                        />
                                                                                                                    )
                                                                                                                )}
                                                                                                                {user.viewingAs ? null : (
                                                                                                                    <Suspense fallback={null}>
                                                                                                                        <YearBanner userId={user.id} />
                                                                                                                    </Suspense>
                                                                                                                )}
                                                                                                                {seasonsOn && countdownChip && !user.viewingAs ? (
                                                                                                                    <NewYearChip
                                                                                                                        design={newYear}
                                                                                                                        hiddenYear={countdownHidden}
                                                                                                                        mutedPacks={seasonal.mutedPacks}
                                                                                                                        calendar={calendar}
                                                                                                                    />
                                                                                                                ) : null}
                                                                                                                <HeaderCastButton />
                                                                                                                <PolarToggle />
                                                                                                                <DesktopUpdateButton />
                                                                                                                {/* On a phone the tab bar carries both (see PhoneTabBar). */}
                                                                                                                <span
                                                                                                                    className={`contents ${PHONE_TABS_HIDE}`}
                                                                                                                >
                                                                                                                    <NotificationBell />
                                                                                                                    <AccountMenu
                                                                                                                        id={
                                                                                                                            user.id
                                                                                                                        }
                                                                                                                        name={
                                                                                                                            user.name
                                                                                                                        }
                                                                                                                        email={
                                                                                                                            user.email
                                                                                                                        }
                                                                                                                        presence={
                                                                                                                            presence.choice
                                                                                                                        }
                                                                                                                        presenceUntil={
                                                                                                                            presence.until
                                                                                                                        }
                                                                                                                        presenceScheduled={
                                                                                                                            presence.scheduled
                                                                                                                        }
                                                                                                                        presenceNextChange={
                                                                                                                            presence.nextChangeAt
                                                                                                                        }
                                                                                                                        status={
                                                                                                                            status.text
                                                                                                                        }
                                                                                                                        statusUntil={
                                                                                                                            status.until
                                                                                                                        }
                                                                                                                        gate={{
                                                                                                                            isAdmin:
                                                                                                                                user.isAdmin,
                                                                                                                            held,
                                                                                                                            installed,
                                                                                                                            limited
                                                                                                                        }}
                                                                                                                    />
                                                                                                                </span>
                                                                                                            </>
                                                                                                        }
                                                                                                    >
                                                                                                        <PageNotices>
                                                                                                            <DeniedNotice />
                                                                                                            <PublicIpDomainBanner />
                                                                                                            <AnnouncementBanners
                                                                                                                user={
                                                                                                                    user
                                                                                                                }
                                                                                                            />
                                                                                                            {user.isAdmin &&
                                                                                                            !user.viewingAs ? (
                                                                                                                <>
                                                                                                                    <LanAddressBanner />
                                                                                                                    <DiskHealthBanner />
                                                                                                                    <DiskAlertBanner />
                                                                                                                </>
                                                                                                            ) : null}
                                                                                                        </PageNotices>
                                                                                                        <RouteSkeletonCapture>
                                                                                                            {
                                                                                                                children
                                                                                                            }
                                                                                                        </RouteSkeletonCapture>
                                                                                                        {seasonsOn && calendar.newYear.enabled && !user.viewingAs ? (
                                                                                                            <NewYearMomentLayer design={newYear} seenYear={newYearSeen} mutedPacks={seasonal.mutedPacks} calendar={calendar} />
                                                                                                        ) : null}
                                                                                                        <ViewAsSync viewKey={viewKeyOf(user)} />
                                                                                                        {user.viewingAs ? (
                                                                                                            <ViewAsBanner
                                                                                                                mode={
                                                                                                                    user
                                                                                                                        .viewingAs
                                                                                                                        .mode
                                                                                                                }
                                                                                                                label={
                                                                                                                    user
                                                                                                                        .viewingAs
                                                                                                                        .label
                                                                                                                }
                                                                                                                actorName={
                                                                                                                    user
                                                                                                                        .viewingAs
                                                                                                                        .actorName
                                                                                                                }
                                                                                                            />
                                                                                                        ) : null}
                                                                                                    </AppShell>
                                                                                                </PhoneTabsProvider>
                                                                                            </SeasonalFrame>
                                                                                        </CallHolder>
                                                                                    </ProfileStyleProvider>
                                                                                </PresenceProvider>
                                                                            </KeyNamesProvider>
                                                                        </ShortcutsProvider>
                                                                    </AppMutesProvider>
                                                                </AppLocksProvider>
                                                            </FavoriteAppsProvider>
                                                        </SelectionMenu>
                                                    </ToastProvider>
                                                </NotificationsProvider>
                                            </AppUnreadDriftProvider>
                                        </AdminWaitingProvider>
                                    </MailUnreadProvider>
                                </ChatUnreadProvider>
                            </SessionScopeProvider>
                        </DisplayFormatProvider>
                    </ShelfScopeProvider>
                </AppUrlProvider>
            </RailNavProvider>
        </CapabilityProvider>
    );

    // The frame's own words - the rail, the switcher, the account menu - for
    // every client component in it.
    return (
        <Messages namespaces={["nav", "chat", "shortcuts", "tours", "polar", "ownership"]}>
            <PolarProvider allowed={polarAccess.use}>{frame}</PolarProvider>
        </Messages>
    );
}

/** The rail's answer for the path this request renders, when it is inside an
 *  installed app or an organization. The path is the one the middleware stamped
 *  (`x-polaris-path`), never one the browser sent. */
async function railSeedFor(user: SessionUser): Promise<RailNavSeed> {
    const path = (await headers()).get("x-polaris-path") ?? "";
    const installedId = installedAppIdForPath(path);
    const orgSlug = orgSlugForPath(path);
    const [installed, org] = await Promise.all([
        installedId ? installedNavFor(user, installedId) : null,
        orgSlug ? orgNavFor(user, orgSlug) : null
    ]);
    return {
        installed: installedId && installed ? { id: installedId, nav: installed } : null,
        org: orgSlug && org ? { slug: orgSlug, nav: org } : null
    };
}
