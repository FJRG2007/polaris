"use client";

/**
 * Per-app left sidebar. Shows the options for whichever app the user is in
 * (resolved from the path), so the rail's contents follow the top-left app
 * switcher. Presentational and path-driven; the AppShell handles the responsive
 * behavior (on narrow viewports the same list is rendered inside the header's
 * navigation drawer instead of beside the content).
 *
 * A few sections are subjects of their own with several screens each - Runners is
 * pools, repositories, runs and secrets. Inside one of those the rail shows that
 * subject instead of the app's list, with a way back at the top: a rail that
 * changes what it contains and offers no way out is a place people get stuck. The
 * exception is a subject somebody reaches without reaching the app around it - a
 * member in Inbox, which Management owns - where "back" would be a page that
 * turns them away, and no link at all is the better of the two.
 *
 * Within one list, screens that belong to the same subject sit under a heading of
 * their own (Account's five security screens). A list where nothing names a group
 * is drawn flat, exactly as before.
 *
 * Every label the catalog declares is drawn in the reader's language
 * (`useNavLabel`); a name somebody chose - an organization, an installed app -
 * is drawn as it is.
 *
 * On a phone (`sheet`) the same entries are drawn as the account screen draws
 * its own - rows a finger's height in rounded groups - since there the rail is a
 * whole screen rather than a column beside the page.
 */

import { usePageSectionEntries } from "@/components/page-sections";
import { IntentLink } from "@/components/intent-link";
import { AppLogo, cn } from "@polaris/ui";
import * as nav from "@/lib/apps";
import { railApps } from "@/lib/app-launcher";
import type { MouseEvent } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, Star } from "lucide-react";
import { SHEET_ROW, SheetGroup, SheetRowLabel } from "@/components/sheet-rows";
import { useLauncherMarks, type LauncherMarks } from "@/components/launcher-waiting";
import { useAppFavorites } from "@/components/use-app-favorites";
import { useLastPlaces } from "@/lib/last-place";
import { AppActionsMenu } from "@/components/app-actions-menu";
import { useFavoriteApps } from "@/components/favorite-apps-context";
import { usePathname } from "next/navigation";
import { hasOrgPermission } from "@polaris/core";
import { railCount } from "@/lib/waiting-counts";
import { badgeLabel } from "@/lib/notification-badge";
import { useAppUnread } from "@/components/app-unread";
import { useAdminWaiting } from "@/components/admin-waiting";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { useInstalledNav, useOrgNav, usePluginNav } from "@/components/rail-nav-seed";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";
import { useDesktopAppSettings, usePhoneAppSettings } from "@/components/desktop-app";

export function AppSidebar({
    appIds = [],
    held = [],
    installed: installedApps = [],
    limited,
    isAdmin = false,
    sheet = false,
    sheetTitle = ""
}: {
    appIds?: string[];
    /**
     * The instance permissions this account holds, out of the ones any section
     * names. Resolved on the server and handed down, because whether somebody
     * holds a capability is a policy evaluation rather than a column - roles,
     * groups, policies and the account's own override all get a say - and none
     * of that can be asked from the browser.
     */
    held?: string[];
    /** The marketplace apps installed, out of the ones any section requires.
     *  Resolved on the server for the same reason; absent means none. */
    installed?: string[];
    /** The section limits this viewer's access limit rules out. */
    limited?: string[];
    isAdmin?: boolean;
    /** Drawn as a phone screen of grouped rows (see the module's note). */
    sheet?: boolean;
    /** That screen's title, which a group heading saying the same leaves out. */
    sheetTitle?: string;
}) {
    const pathname = usePathname();
    const pageGroups = usePageSectionEntries();
    const label = useNavLabel();
    const t = useTranslations("nav");
    const app = nav.resolveActiveApp(pathname);
    const { favorites, order, openLauncher } = useFavoriteApps();
    // Null everywhere except inside an organization, where it says what this
    // reader may open. Handed down by the server render that drew the screen (see
    // `rail-nav-seed`), so it is never later than the screen; absent only for an
    // organization this reader cannot open, which draws the baseline rail.
    const org = useOrgNav(nav.orgSlugForPath(pathname));
    // The same, for an installed app: the path carries an id, and what that id is
    // called and which of its screens this reader may open only the server knows.
    // A bridge or a database answers with no screens and keeps the Apps rail.
    const installedId = nav.installedAppIdForPath(pathname);
    const installed = useInstalledNav(installedId);
    // A device plugin's screens are its manifest's, which only its page reads
    // (from the desktop); until then the rail holds the ones every plugin has.
    const pluginId = nav.pluginIdForPath(pathname);
    const plugin = usePluginNav(pluginId);
    const subapp =
        (installedId && installed ? nav.installedAppSubapp(installedId, installed) : null) ??
        (pluginId ? nav.pluginSubapp(pluginId, plugin) : null) ??
        nav.resolveSubapp(pathname);
    // A game server's screens are one page that switches in place, as its own tab
    // bar on a phone does: the panel keeps its live reading across the switch
    // rather than being drawn again from the server.
    const inPlaceBase = subapp && installedId && subapp.id === `installed:${installedId}` ? subapp.base : undefined;

    // Hidden sections still nest under a root, so the whole list decides what is
    // an exact match even though only some of it is drawn.
    //
    // The Overview is the exception: it belongs to no app's list of screens
    // because it is a window onto all of them, which left the rail empty on the
    // one screen where somebody has not yet decided where they are going. Its
    // rail is the apps themselves - only the favorites, in the order the app
    // menu was arranged in, and a way to the rest. Thirty apps in a rail is a
    // list to read; the app menu is where the whole set is searched.
    const onOverview = !subapp && app.id === nav.OVERVIEW_APP_ID;
    // What the reader pinned inside this app, under its screens.
    const pinned = useAppFavorites(!subapp && app.favorites ? app.id : null);
    const railIds = onOverview ? railApps({ available: appIds, favorites, arranged: order }) : [];
    const moreApps =
        onOverview && appIds.filter((id) => id !== nav.OVERVIEW_APP_ID).length > railIds.length;
    // The list of apps marks an app read from its row, exactly as the app menu's
    // tile does - one hook for the whole rail, asked only while a row it draws has
    // something waiting, so an empty rail costs no request.
    const unread = useAppUnread();
    const marks = useLauncherMarks(railIds.some((id) => (unread[id] ?? 0) > 0));
    const desktop = useDesktopAppSettings();
    const phone = usePhoneAppSettings();
    const sections = subapp
        ? subapp.sections
        : onOverview
          ? appRail(railIds)
          : (nav.APP_SECTIONS[app.id] ?? []);
    const items = sections.filter((section) => {
        if (section.hidden) return false;
        // A screen this account cannot open is left out rather than drawn and
        // then refused on the click. Being told "that page is not open to your
        // role" after following a link the app itself offered is the worst of
        // the three: it advertises something, spends a navigation, and says no
        // somewhere nobody can act on it. A screen for an app nobody installed is
        // left out the same way.
        if (!nav.sectionOffered(section, { isAdmin, held, installed: installedApps, limited, desktop, phone })) return false;
        // Outside an organization - and inside one before the answer arrives -
        // the baseline rail is the entries that ask for nothing.
        if (!org) return !section.permission;
        // Inside one, an entry that names no permission still asks for `org.read`,
        // which every role carries and the owner's successor does not: they are
        // here for the one screen that lets them close it, and nothing else.
        if (section.orgDeleter === true && org.canDelete) return true;
        return hasOrgPermission(org.permissions, section.permission ?? "org.read");
    });
    if (items.length === 0 && pageGroups.length === 0) return null;

    // The ungrouped screens keep the list's own heading; each named group follows
    // in the order it first appears, so the rail reads in the order it is declared.
    // Inside an organization the heading is its name once that is known, and its
    // handle until then - the rail is drawn from the path, and the path only
    // carries the handle.
    //
    // Only a subject from the catalog has a label to translate. An
    // organization's heading is its name or handle, and an installed app's is
    // the name it was given - data, drawn as it is.
    const heading = subapp
        ? (org?.name ?? (nav.APP_SUBAPPS.includes(subapp) ? label(subapp.label) : subapp.label))
        : onOverview && favorites.some((id) => railIds.includes(id))
          ? t("switcher.favorites")
          : label(app.id === nav.OVERVIEW_APP_ID ? "Apps" : app.label);
    const groups = nav.sectionGroups(items, heading, label);
    // The sections of the page on screen, under the app's own screens.
    const pageRows = (group: (typeof pageGroups)[number], isSheet: boolean) =>
        group.sections.map((section) => {
            const tab = !section.href;
            const href = section.href ?? `${pathname}?tab=${section.id}`;
            return (
                <RailLink
                    key={`${group.key}:${section.id}`}
                    item={{ label: section.label, href, icon: section.icon }}
                    named
                    pathname={pathname}
                    sections={[]}
                    inApp
                    sheet={isSheet}
                    current={tab ? group.current === section.id : pathname === href}
                    onSelect={tab ? () => group.onSelect?.(section.id) : undefined}
                />
            );
        });

    // Drawn unless the way back leads somewhere this account cannot go.
    const showParent =
        subapp !== null && (!subapp.parentAppId || appIds.includes(subapp.parentAppId));

    if (sheet) {
        const inApp = subapp !== null || app.id !== nav.OVERVIEW_APP_ID;
        return (
            <nav className="flex min-w-0 flex-col gap-5">
                {subapp && showParent ? (
                    <SheetGroup>
                        <IntentLink href={subapp.parent.href} className={SHEET_ROW}>
                            <ChevronLeft className="size-5 shrink-0 text-muted-foreground rtl:rotate-180" />
                            <SheetRowLabel>{label(subapp.parent.label)}</SheetRowLabel>
                        </IntentLink>
                    </SheetGroup>
                ) : null}
                {groups.map((group) => (
                    <SheetGroup key={group.label} title={group.label === sheetTitle ? undefined : group.label}>
                        {group.items.map((item) => (
                            <RailLink
                                key={item.href}
                                item={item}
                                pathname={pathname}
                                sections={sections}
                                inApp={inApp}
                                inPlaceBase={inPlaceBase}
                                mark={marks.markAction}
                                sheet
                            />
                        ))}
                    </SheetGroup>
                ))}
                {pageGroups.map((group) => (
                    <SheetGroup key={group.key} title={group.heading}>
                        {pageRows(group, true)}
                    </SheetGroup>
                ))}
                {pinned.length > 0 ? (
                    <SheetGroup title={t("switcher.favorites")}>
                        {pinned.map((item) => (
                            <RailLink
                                key={item.id}
                                item={{ label: item.label, href: item.href, icon: Star }}
                                named
                                pathname={pathname}
                                sections={[]}
                                inApp
                                sheet
                            />
                        ))}
                    </SheetGroup>
                ) : null}
                {moreApps ? (
                    <SheetGroup>
                        <button type="button" data-closes-nav="" onClick={openLauncher} className={SHEET_ROW}>
                            <LayoutGrid className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <SheetRowLabel>{t("switcher.moreApps")}</SheetRowLabel>
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
                        </button>
                    </SheetGroup>
                ) : null}
            </nav>
        );
    }

    return (
        <nav className="flex flex-col gap-1">
            {subapp && showParent ? (
                <IntentLink
                    href={subapp.parent.href}
                    className="mb-1 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <ChevronLeft className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate" title={label(subapp.parent.label)}>
                        {label(subapp.parent.label)}
                    </span>
                </IntentLink>
            ) : null}
            {groups.map((group, index) => (
                <div key={group.label} className={cn("flex flex-col gap-0.5", index > 0 && "mt-4")}>
                    <p
                        className="truncate px-2 pb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle"
                        title={group.label}
                    >
                        {group.label}
                    </p>
                    {group.items.map((item) => (
                        <RailLink
                            key={item.href}
                            item={item}
                            pathname={pathname}
                            sections={sections}
                            inApp={subapp !== null || app.id !== nav.OVERVIEW_APP_ID}
                            inPlaceBase={inPlaceBase}
                            mark={marks.markAction}
                        />
                    ))}
                </div>
            ))}
            {pageGroups.map((group, index) => (
                <div key={group.key} className={cn("flex flex-col gap-0.5", groups.length + index > 0 && "mt-4")}>
                    <p
                        className="truncate px-2 pb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle"
                        title={group.heading}
                    >
                        {group.heading}
                    </p>
                    {pageRows(group, false)}
                </div>
            ))}
            {pinned.length > 0 ? (
                <div className="mt-4 flex flex-col gap-0.5">
                    <p className="truncate px-2 pb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle">
                        {t("switcher.favorites")}
                    </p>
                    {pinned.map((item) => (
                        <RailLink
                            key={item.id}
                            item={{ label: item.label, href: item.href, icon: Star }}
                            named
                            pathname={pathname}
                            sections={[]}
                            inApp
                        />
                    ))}
                </div>
            ) : null}
            {moreApps ? (
                // A button rather than a link: it opens the app menu in the top
                // bar, which is where every app is. Marked so the phone drawer
                // this rail is also drawn in closes first.
                <button
                    type="button"
                    data-closes-nav=""
                    onClick={openLauncher}
                    className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                >
                    <LayoutGrid
                        className="size-4 shrink-0 text-foreground-subtle"
                        aria-hidden="true"
                    />
                    <span className="truncate">{t("switcher.moreApps")}</span>
                </button>
            ) : null}
        </nav>
    );
}

/** These apps, in this order, as rail entries (see `railApps` for which). */
function appRail(appIds: readonly string[]): nav.AppSection[] {
    return appIds.flatMap((id) => {
        const app = nav.POLARIS_APPS.find((candidate) => candidate.id === id);
        return app ? [{ label: app.label, href: app.href, icon: app.icon }] : [];
    });
}

/** The Chat entry, by the one thing a rail entry is keyed on. Read off the
 *  app list rather than written again, so a move takes the badge with it. */
/** Which app a rail entry belongs to, by the address it points at. Built from
 *  the catalog rather than written out, so an app that starts counting needs
 *  nothing here. */
const APP_BY_HREF: Readonly<Record<string, string>> = Object.fromEntries(
    nav.POLARIS_APPS.map((app) => [app.href, app.id])
);

/**
 * What an app's badge is counting, said in words, for a tooltip and a screen
 * reader.
 *
 * The badge machinery deliberately does not know which app it is drawing (see
 * `app-unread`), so the words are the catalog's: an app that counts something
 * other than messages has its own sentence under `waiting.byApp` - Management
 * counts reports and updates, and "3 unread messages" there would describe a
 * published build as post. Every other app counts messages.
 */
function waitingLabel(appId: string, count: number, t: NamespaceTranslator<"nav">): string {
    const own = `waiting.byApp.${appId}`;
    return t.has(own) ? t(own as NamespaceKey<"nav">, { count }) : t("waiting.unread", { count });
}

function RailLink({
    item,
    named = false,
    pathname,
    sections,
    inApp,
    mark,
    sheet = false,
    inPlaceBase,
    current,
    onSelect
}: {
    item: nav.AppSection;
    /** A name somebody chose, drawn as it is rather than translated. */
    named?: boolean;
    pathname: string;
    sections: readonly nav.AppSection[];
    /** Whether this rail is one app's screens rather than the list of apps. */
    inApp: boolean;
    /** The app's own "mark read", for a row in the list of apps. */
    mark?: LauncherMarks["markAction"];
    /** A row of the phone screen rather than of the column. */
    sheet?: boolean;
    /** The page whose screens this row switches between without a navigation. */
    inPlaceBase?: string;
    /** Whether this row is where the reader is, when the path alone cannot say. */
    current?: boolean;
    /** A tab of the page on screen: shown in place, without a navigation. */
    onSelect?: () => void;
}) {
    const active = current ?? nav.isSectionActive(pathname, item.href, sections);
    const Icon = item.icon;
    const t = useTranslations("nav");
    const translate = useNavLabel();
    const label = named ? item.label : translate(item.label);
    const waiting = useAppUnread();
    const admin = useAdminWaiting();
    // Only where there is something, and on the entry the count is about: an app
    // in the list of apps, or the one screen inside an app that holds it - see
    // `railCount`. A count beside every entry would be a rail of numbers; what
    // this answers is "is anybody waiting for me".
    const appId = APP_BY_HREF[item.href] ?? "";
    const unread = railCount({ href: item.href, appId, inApp, waiting, admin });
    // An app in the list of apps opens where it was left, exactly as the
    // launcher opens it; an app's own screens are addresses, not apps.
    const places = useLastPlaces(!inApp && appId ? [{ id: appId, href: item.href }] : []);
    const href = (!inApp && places[appId]) || item.href;
    // Offered only on a row whose badge is up: the mark is the badge's, and the
    // app's own "read" decides whether there is anything it can take down.
    const markRead = !inApp && appId && unread > 0 ? (mark?.(appId, label) ?? null) : null;
    const shortMark = markRead && mark ? mark(appId, label, true) : null;
    // The active row is the one place the rail spends color: a faint accent fill
    // and an accent icon. Everything else is a hover away and stays neutral, so
    // where you are is readable at a glance rather than hunted for.
    const link = (
        <IntentLink
            href={href}
            data-closes-nav={onSelect ? "" : undefined}
            onClick={
                onSelect
                    ? (event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                          event.preventDefault();
                          onSelect();
                          window.history.replaceState(null, "", href);
                      }
                    : inPlaceBase
                      ? (event) => switchInPlace(event, inPlaceBase, href, pathname)
                      : undefined
            }
            aria-current={active ? "page" : undefined}
            className={cn(
                sheet
                    ? SHEET_ROW
                    : "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground",
                active &&
                    (sheet
                        ? "bg-primary/15 font-medium hover:bg-primary/15"
                        : "bg-primary/15 font-medium text-foreground hover:bg-primary/15")
            )}
        >
            {/* The list of apps shows each app's own logo, so an app is found by
                its color before its name is read; an app's screens stay plain. */}
            <AppLogo
                appId={inApp ? "" : appId}
                size={sheet ? 20 : 16}
                fallback={
                    <Icon
                        className={cn(
                            sheet ? "size-5 shrink-0" : "size-4 shrink-0",
                            active ? "text-primary" : "text-foreground-subtle"
                        )}
                    />
                }
            />
            <span className={cn("truncate", sheet && "min-w-0 flex-1")} title={label}>
                {label}
            </span>
            {unread > 0 ? (
                <span
                    aria-label={waitingLabel(appId, unread, t)}
                    title={waitingLabel(appId, unread, t)}
                    className={cn(
                        "ms-auto shrink-0 rounded-full bg-primary px-1.5 text-[0.6875rem] font-medium leading-4 text-primary-foreground",
                        // The mark takes the badge's place while it is offered.
                        markRead &&
                            "[@media(hover:hover)]:group-focus-within/rail:invisible [@media(hover:hover)]:group-hover/rail:invisible"
                    )}
                    data-rail-badge=""
                >
                    {badgeLabel(unread)}
                </span>
            ) : null}
            {sheet ? (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
            ) : null}
        </IntentLink>
    );
    const row = markRead ? (
        <div className="group/rail relative min-w-0">
            {link}
            {/* Beside the link rather than in it: a button inside an anchor is
                not a button. Shown on hover and on focus, reached by Tab after
                its row; on a touch screen the long press offers it instead. */}
            <button
                type="button"
                aria-label={markRead.label}
                title={markRead.label}
                data-rail-mark={appId}
                onClick={markRead.onSelect}
                className="absolute end-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground opacity-0 transition-opacity duration-fast hover:bg-card-hover hover:text-foreground focus-visible:opacity-100 group-focus-within/rail:opacity-100 group-hover/rail:opacity-100 [@media(hover:none)]:hidden [&_svg]:size-3.5 [&_svg]:shrink-0"
            >
                {markRead.icon}
            </button>
        </div>
    ) : (
        link
    );
    return !inApp && appId ? (
        <AppActionsMenu appId={appId} markRead={shortMark}>
            {row}
        </AppActionsMenu>
    ) : (
        row
    );
}

/**
 * Move between the screens of one page by its address alone. A plain click only,
 * and only from inside that page: a modified click still opens a new tab, and
 * arriving from anywhere else is a navigation like any other.
 */
function switchInPlace(event: MouseEvent<HTMLAnchorElement>, base: string, href: string, pathname: string): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return;
    event.preventDefault();
    if (href !== pathname) window.history.pushState(null, "", href);
}
