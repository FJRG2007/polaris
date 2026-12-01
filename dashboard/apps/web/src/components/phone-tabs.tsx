"use client";

/**
 * The tab bar along the bottom of every screen on a phone, the way Discord,
 * Telegram and Signal move between their few places: Home, the apps this
 * account opens most, the notification center and "You" - the account screen
 * (see AccountSheet). Below `sm` only; from there up the same places are the
 * app menu, the bell and the face in the header, and nothing changes.
 *
 * The apps are the ones somebody pinned there (`phoneTabs`, kept on the
 * account), and otherwise chosen for them the way Teams and Outlook fill their
 * bars: what they open most on this phone, then their favorites, then the
 * places a phone is mostly for - Chat, then Mail. Not the app menu's order: an
 * arrangement made on a computer's grid says nothing about the four places a
 * thumb reaches, and an account with nothing used yet got the first apps of
 * the catalog (Apps, Game servers) where its conversations should have been.
 * Drawn from the apps this account can reach - the same list the menu is - so
 * it never offers one that would turn them away; everything else is in the
 * app menu and the rail as before. "Tab bar" on the account screen pins them.
 *
 * A screen with tabs of its own (Chat's sections) owns the bottom of the screen
 * instead: it calls `useOwnBottomTabs()`, or renders `<OwnBottomTabs />` from a
 * server layout, and this bar steps aside for as long as it is mounted. Its own
 * bar then clears the home indicator itself (BottomTabs does), and the shell
 * stops padding for it either way (`data-shell-tabs` in AppShell).
 */

import * as nav from "@/lib/apps";
import { ArrowLeft, Bell, Check, House } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { readMenuUsage } from "@/lib/app-usage";
import { useLastPlaces } from "@/lib/last-place";
import { useAppUnread } from "@/components/app-unread";
import { BottomTabs, type BottomTab } from "@polaris/ui";
import { usePathname, useRouter } from "next/navigation";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { PolarisAppIcon } from "@/components/polaris-app-icon";
import { MAX_PHONE_TABS, usageScore, type AppUsage } from "@/lib/app-launcher";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useFavoriteApps } from "@/components/favorite-apps-context";
import { useNotificationFeed } from "@/components/notifications/notifications-provider";
import { setAccountSheetOpen, useAccountSheetOpen } from "@/components/account-sheet-state";
import { useBottomTabsOwned } from "@/components/phone-tabs-owner";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

/** How many apps get a tab of their own, between Home and the bell: five tabs
 *  in all, as many as a phone's width holds with a readable name under each. */
export const PHONE_TAB_APPS = MAX_PHONE_TABS;

/** What a phone is mostly opened for, first to last: the bar's choice for an
 *  account that has not shown it anything else yet. */
export const PHONE_FIRST = ["chat", "mail", "calendar", "tasks", "notes", "drive"] as const;

/** How much use (the decayed count of opens, see `usageScore`) puts an app in
 *  the bar on its own: about two opens lately. One look at an app is not a
 *  habit, and should not push Chat out of the bar for a week. */
export const PHONE_USAGE_MIN = 2;

/** Where the notification center is; the bell goes to the same page. */
const NOTIFICATIONS_PATH = "/account/notifications";

/** Apps that already have a tab of their own: Home is the Overview, and "You"
 *  is the account. */
const OWN_TAB = new Set([nav.OVERVIEW_APP_ID, "account"]);

/** The apps the bar can hold for this account: what it can reach, less the
 *  two places that have a tab of their own. */
export function phoneTabChoices(appIds: readonly string[]): string[] {
    return appIds.filter(
        (id) => !OWN_TAB.has(id) && nav.POLARIS_APPS.some((app) => app.id === id && !app.hidden)
    );
}

/** The tabs the bar draws, in order: the pinned ones, then by use on this
 *  phone, then the favorites, then `PHONE_FIRST`, then the catalog. Pure, so the
 *  choice can be asserted. */
export function phoneTabApps({
    appIds,
    pinned = [],
    favorites,
    usage,
    now
}: {
    appIds: readonly string[];
    pinned?: readonly string[];
    favorites: readonly string[];
    usage: AppUsage;
    now: number;
}): string[] {
    const available = phoneTabChoices(appIds);
    const rank = (list: readonly string[], id: string) => {
        const at = list.indexOf(id);
        return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    const used = (id: string) => {
        const score = usageScore(usage[id], now);
        return score >= PHONE_USAGE_MIN ? score : 0;
    };
    const chosen = pinned.filter((id) => available.includes(id));
    const rest = available
        .filter((id) => !chosen.includes(id))
        .map((id, registry) => ({ id, registry, used: used(id) }))
        .sort(
            (left, right) =>
                right.used - left.used ||
                rank(favorites, left.id) - rank(favorites, right.id) ||
                rank(PHONE_FIRST, left.id) - rank(PHONE_FIRST, right.id) ||
                left.registry - right.registry
        )
        .map((entry) => entry.id);
    return [...chosen, ...rest].slice(0, PHONE_TAB_APPS);
}

let editing = false;
const editorListeners = new Set<() => void>();

/** Open or close the screen that picks the bar's apps. Opened from the account
 *  screen, drawn by the bar, which holds the apps this account can reach. */
export function setPhoneTabsEditorOpen(next: boolean): void {
    if (editing === next) return;
    editing = next;
    for (const listener of editorListeners) listener();
}

function usePhoneTabsEditorOpen(): boolean {
    return useSyncExternalStore(
        (notify) => {
            editorListeners.add(notify);
            return () => editorListeners.delete(notify);
        },
        () => editing,
        () => false
    );
}

/**
 * Pick the apps of the tab bar: pressing one pins it in the next free tab,
 * pressing it again gives the tab back, and the second can trade places with
 * the first. Applied as it is pressed - the bar behind follows - and kept on
 * the account. "Choose for me" hands the tabs back to the bar.
 */
export function PhoneTabsEditor({
    choices,
    shown,
    labelOf
}: {
    /** Every app the bar could hold, in the catalog's order. */
    choices: readonly string[];
    /** What the bar draws now, pinned or not. */
    shown: readonly string[];
    labelOf: (id: string) => string;
}) {
    const t = useTranslations("nav");
    const open = usePhoneTabsEditorOpen();
    const { phoneTabs, setPhoneTabs } = useFavoriteApps();
    const pinned = phoneTabs.filter((id) => choices.includes(id));
    const full = pinned.length >= PHONE_TAB_APPS;
    const toggle = (id: string) => {
        if (pinned.includes(id)) setPhoneTabs(pinned.filter((other) => other !== id));
        else if (!full) setPhoneTabs([...pinned, id]);
    };
    const moveLeft = (id: string) => {
        const at = pinned.indexOf(id);
        if (at <= 0) return;
        const next = [...pinned];
        [next[at - 1], next[at]] = [next[at]!, next[at - 1]!];
        setPhoneTabs(next);
    };
    return (
        <Dialog open={open} onOpenChange={setPhoneTabsEditorOpen}>
            <DialogContent className="flex max-w-md flex-col">
                <DialogHeader>
                    <DialogTitle>{t("phoneTabs.edit.title")}</DialogTitle>
                    <DialogDescription>
                        {pinned.length > 0 ? t("phoneTabs.edit.pinned") : t("phoneTabs.edit.automatic")}
                    </DialogDescription>
                </DialogHeader>
                <ul className="flex min-h-0 min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-xl bg-surface">
                    {choices.map((id) => {
                        const slot = pinned.indexOf(id);
                        const name = labelOf(id);
                        const blocked = slot < 0 && full;
                        return (
                            <li key={id} className="flex min-w-0 items-center">
                                <button
                                    type="button"
                                    aria-pressed={slot >= 0}
                                    aria-disabled={blocked || undefined}
                                    title={blocked ? t("phoneTabs.edit.full") : name}
                                    onClick={() => toggle(id)}
                                    className={cn(
                                        "flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-start text-sm transition-colors duration-fast hover:bg-muted active:bg-muted [-webkit-tap-highlight-color:transparent]",
                                        blocked && "text-muted-foreground"
                                    )}
                                >
                                    <PolarisAppIcon appId={id} label={name} size={20} />
                                    <span className="min-w-0 flex-1 truncate">{name}</span>
                                    {slot >= 0 ? (
                                        <span className="flex shrink-0 items-center gap-1 text-xs text-primary">
                                            <Check className="size-4 shrink-0" aria-hidden="true" />
                                            {slot + 1}
                                        </span>
                                    ) : shown.includes(id) && pinned.length === 0 ? (
                                        <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
                                            {t("phoneTabs.edit.inBar")}
                                        </span>
                                    ) : null}
                                </button>
                                {slot > 0 ? (
                                    <button
                                        type="button"
                                        onClick={() => moveLeft(id)}
                                        aria-label={t("phoneTabs.edit.moveLeft", { name })}
                                        title={t("phoneTabs.edit.moveLeft", { name })}
                                        className="me-1 grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                                    >
                                        <ArrowLeft className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
                                    </button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
                {full ? <p className="mt-3 text-xs text-muted-foreground">{t("phoneTabs.edit.full")}</p> : null}
                <DialogFooter>
                    <Button
                        variant="ghost"
                        aria-disabled={pinned.length === 0 || undefined}
                        title={pinned.length === 0 ? t("phoneTabs.edit.automatic") : undefined}
                        onClick={() => {
                            if (pinned.length > 0) setPhoneTabs([]);
                        }}
                    >
                        {t("phoneTabs.edit.reset")}
                    </Button>
                    <Button onClick={() => setPhoneTabsEditorOpen(false)}>{t("phoneTabs.edit.done")}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function PhoneTabBar({
    person,
    appIds,
    guestAppIds = [],
    otherwiseAppIds = []
}: {
    person: { id: string; name: string };
    /** The apps this account can reach, as the app menu is handed them. */
    appIds: string[];
    guestAppIds?: string[];
    otherwiseAppIds?: string[];
}) {
    const owned = useBottomTabsOwned();
    const t = useTranslations("nav");
    const label = useNavLabel();
    const router = useRouter();
    const pathname = usePathname();
    const accountOpen = useAccountSheetOpen();
    const waiting = useAppUnread();
    const { unread } = useNotificationFeed();
    const { favorites, phoneTabs } = useFavoriteApps();
    const places = useLastPlaces(nav.POLARIS_APPS);
    const [usage, setUsage] = useState<{ usage: AppUsage; at: number }>({ usage: {}, at: 0 });

    // Re-read on every navigation, as the app menu does: the visit just made
    // is part of what "most used" means.
    useEffect(() => {
        setUsage(readMenuUsage());
    }, [pathname]);

    // Marked rather than left out, so the shell still knows the bottom of the
    // screen is a bar's and does not pad it a second time.
    if (owned) return <span data-shell-tabs="owned" hidden />;

    const current = nav.resolveActiveApp(pathname).id;
    const go = (href: string) => () => {
        setAccountSheetOpen(false);
        router.push(href);
    };
    const shown = phoneTabApps({ appIds, pinned: phoneTabs, favorites, usage: usage.usage, now: usage.at });
    const nameOf = (id: string) => {
        const app = nav.POLARIS_APPS.find((entry) => entry.id === id);
        if (!app) return id;
        const guest = nav.guestFace(app, guestAppIds.includes(id), otherwiseAppIds.includes(id));
        return label(guest ? guest.label : app.label);
    };
    const apps = shown.flatMap(
        (id): BottomTab[] => {
            const app = nav.POLARIS_APPS.find((entry) => entry.id === id);
            if (!app) return [];
            const guest = nav.guestFace(app, guestAppIds.includes(id), otherwiseAppIds.includes(id));
            const name = label(guest ? guest.label : app.label);
            return [
                {
                    id,
                    label: name,
                    icon: <PolarisAppIcon appId={id} label={name} size={20} />,
                    active: !accountOpen && current === id,
                    badge: waiting[id] ?? 0,
                    onSelect: go(guest ? guest.href : (places[id] ?? app.href))
                }
            ];
        }
    );
    const onNotifications = pathname.startsWith(NOTIFICATIONS_PATH);
    const tabs: BottomTab[] = [
        {
            id: "home",
            label: t("phoneTabs.home"),
            icon: <House />,
            active: !accountOpen && current === nav.OVERVIEW_APP_ID,
            onSelect: go("/home")
        },
        ...apps,
        {
            id: "notifications",
            label: t("phoneTabs.notifications"),
            icon: <Bell />,
            active: !accountOpen && onNotifications,
            badge: unread,
            onSelect: go(NOTIFICATIONS_PATH)
        },
        {
            id: "you",
            label: t("phoneTabs.you"),
            icon: <Avatar person={person} size={20} status={false} className="shrink-0" />,
            active: accountOpen || (current === "account" && !onNotifications),
            onSelect: () => setAccountSheetOpen(true)
        }
    ];

    return (
        <div data-shell-tabs="global" className="contents sm:hidden">
            <BottomTabs tabs={tabs} label={t("phoneTabs.label")} />
            <PhoneTabsEditor choices={phoneTabChoices(appIds)} shown={shown} labelOf={nameOf} />
        </div>
    );
}
