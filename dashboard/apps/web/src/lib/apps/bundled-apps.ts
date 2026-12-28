/**
 * The apps this image carries, as their own manifests describe them.
 *
 * Every app under `dashboard/apps/` declares in its package.json
 * (`polaris.catalog`) what the dashboard draws for it: its names in every
 * language, its icon, where it opens, its place on the rail and its screens,
 * the switch at the top of its rail and its store page. The build copies those
 * into `bundled-apps.generated.json` (`node scripts/app-catalog.mjs --bundled`),
 * and the catalog, the switcher and the rail read them from here. Nothing in the
 * dashboard names one of these apps to draw it, so an app added under
 * `dashboard/apps/` is drawn the day it is added, and one the published catalog
 * brings later is drawn by the same code (BUG-0228).
 *
 * Client-safe: plain data and icons, no server import.
 */

import generated from "./bundled-apps.generated.json";
import type { NotificationGroup, Permission } from "@polaris/core";
import type { AppEntry, AppSection, AppSubapp } from "@/lib/apps";
import type { AppCapability, AppCategory, AppManifest } from "./catalog";
import {
    Activity,
    AlarmClock,
    ArrowLeftRight,
    BatteryCharging,
    Bell,
    Bike,
    BookOpen,
    Boxes,
    Building2,
    CalendarClock,
    CalendarDays,
    Cctv,
    ChartColumn,
    ChefHat,
    Clock,
    Cloud,
    ConciergeBell,
    Contact,
    CreditCard,
    Earth,
    EyeOff,
    FileInput,
    FileText,
    Gamepad2,
    Gauge,
    Gift,
    Globe,
    HandPlatter,
    HandCoins,
    Handshake,
    HardDrive,
    History,
    Hourglass,
    House,
    Joystick,
    Landmark,
    Languages,
    Layers,
    LayoutDashboard,
    LayoutGrid,
    Link2,
    ListChecks,
    Megaphone,
    MessageCircle,
    MessageSquare,
    Monitor,
    MonitorSmartphone,
    Move,
    Package,
    Percent,
    PiggyBank,
    Plus,
    Power,
    Printer,
    QrCode,
    Repeat,
    ScanFace,
    Server,
    Settings,
    ShieldCheck,
    SlidersHorizontal,
    SquareTerminal,
    Store,
    Sunrise,
    TabletSmartphone,
    Tags,
    Target,
    Timer,
    ToggleRight,
    TrendingUp,
    Users,
    UtensilsCrossed,
    Video,
    Wallet,
    Watch,
    Wifi,
    Workflow,
    type LucideIcon
} from "lucide-react";

/** Words in every language the manifest has, English always among them. */
export type Localized = Readonly<Record<string, string>> & { readonly "en-US": string };

/** What an app says about its store page. */
export interface AppStoreMeta {
    /** The day it entered the catalog: what "Recently added" sorts by. */
    readonly released?: string;
    /** Its place in the store's own order, lowest first. */
    readonly rank?: number;
    /** Offered in the featured row, when it has a capture to show. */
    readonly featured?: boolean;
    /** The captures under `public/marketplace`, by slug, in the order shown. */
    readonly screenshots?: readonly string[];
    /** The products it does the job of, each with its tile under `public/logos/brands`. */
    readonly replaces?: readonly {
        readonly name: string;
        readonly logo: string;
        readonly section?: string;
    }[];
}

/** One bundled app's manifest, as `scripts/app-catalog.mjs` copies it. */
export interface BundledApp {
    readonly id: string;
    readonly version: string;
    readonly name: Localized;
    readonly summary: Localized;
    readonly description: Localized;
    readonly category: string;
    readonly keywords: readonly string[];
    /** A name from `APP_ICONS`; anything else is drawn as a package. */
    readonly icon?: string;
    /** Its home: the root of its own routes. */
    readonly opensAt?: string;
    readonly settingsAt?: string;
    readonly capabilities?: readonly string[];
    readonly instanceWide?: boolean;
    readonly consent?: { readonly label: string; readonly url: string };
    /** Its place in the app switcher. */
    readonly nav?: {
        /** The switcher's id for it, where that is not the app's own (an id people's saved rails already use). */
        readonly id?: string;
        readonly label?: Localized;
        readonly description?: Localized;
        readonly category: string;
        readonly permission: string;
        /** The switcher entry it follows, so the switcher keeps the order people know. */
        readonly after?: string;
        readonly notificationGroups?: readonly string[];
        /** Commit scopes in Polaris's own history that mean this app where they are not its id (the update changelog's logo). */
        readonly scopes?: readonly string[];
        readonly favorites?: boolean;
    };
    /** Its screens, for its rail and for search. */
    readonly sections?: readonly BundledSection[];
    /**
     * A part of it with screens of its own - its settings - that takes the rail
     * over while one of them is open, with a way back to the app, the way
     * Runners does inside Apps (`AppSubapp`).
     */
    readonly subapps?: readonly {
        readonly id: string;
        readonly label: Localized;
        readonly icon?: string;
        /** The path it owns; every screen under it shows this rail. */
        readonly base: string;
        readonly sections: readonly BundledSection[];
    }[];
    readonly store?: AppStoreMeta;
    /** What uninstalling it says beyond the usual sentence, with `{name}` for its name. */
    readonly uninstallWarning?: Localized;
    /** Said as well when its data is deleted with it. */
    readonly uninstallWarningWhenDeleting?: boolean;
}

/** One screen of an app, as its manifest declares it. */
interface BundledSection {
    readonly label: Localized;
    readonly path: string;
    readonly icon?: string;
    readonly group?: string;
    readonly permission?: string;
    readonly limitFeature?: string;
    readonly requiresApp?: string;
    readonly keywords: readonly Localized[];
    readonly hidden?: boolean;
    /**
     * Another app's rail it joins instead of its own (`apps`): filed
     * there, shown only while this app is installed, labeled in its own words.
     */
    readonly rail?: string;
}

/** Every app this image carries, sorted by id. */
export const BUNDLED_APPS: readonly BundledApp[] = generated as unknown as readonly BundledApp[];

/**
 * The icons a manifest may name. A design vocabulary, not a list of apps: a
 * manifest names one of these, and a name missing here draws the package icon
 * rather than failing.
 */
export const APP_ICONS: Readonly<Record<string, LucideIcon>> = {
    Activity,
    AlarmClock,
    ArrowLeftRight,
    BatteryCharging,
    Bell,
    Bike,
    BookOpen,
    Boxes,
    Building2,
    CalendarClock,
    CalendarDays,
    Cctv,
    ChartColumn,
    ChefHat,
    Clock,
    Cloud,
    ConciergeBell,
    Contact,
    CreditCard,
    Earth,
    EyeOff,
    FileInput,
    FileText,
    Gamepad2,
    Gauge,
    Gift,
    Globe,
    HandPlatter,
    HandCoins,
    Handshake,
    HardDrive,
    History,
    Hourglass,
    House,
    Joystick,
    Landmark,
    Languages,
    Layers,
    LayoutDashboard,
    LayoutGrid,
    Link2,
    ListChecks,
    Megaphone,
    MessageCircle,
    MessageSquare,
    Monitor,
    MonitorSmartphone,
    Move,
    Package,
    Percent,
    PiggyBank,
    Plus,
    Power,
    Printer,
    QrCode,
    Repeat,
    ScanFace,
    Server,
    Settings,
    ShieldCheck,
    SlidersHorizontal,
    SquareTerminal,
    Store,
    Sunrise,
    TabletSmartphone,
    Tags,
    Target,
    Timer,
    ToggleRight,
    TrendingUp,
    Users,
    UtensilsCrossed,
    Video,
    Wallet,
    Watch,
    Wifi,
    Workflow
};

/** The icon a manifest names, or the package icon. */
export function appIcon(name: string | undefined): LucideIcon {
    return (name ? APP_ICONS[name] : undefined) ?? Package;
}

const MARKETPLACE_CATEGORIES: readonly AppCategory[] = [
    "Messaging",
    "Productivity",
    "AI",
    "Games",
    "Game servers",
    "Home",
    "Tools"
];

/** A bundled app as the catalog reads a manifest: in English, its other languages in `words`. */
export function bundledManifest(app: BundledApp): AppManifest {
    return {
        id: app.id,
        name: app.name["en-US"],
        summary: app.summary["en-US"],
        description: app.description["en-US"],
        words: { name: app.name, summary: app.summary, description: app.description },
        category: (MARKETPLACE_CATEGORIES as readonly string[]).includes(app.category)
            ? (app.category as AppCategory)
            : "Tools",
        icon: appIcon(app.icon),
        ...(app.opensAt ? { opensAt: app.opensAt } : {}),
        ...(app.settingsAt ? { settingsAt: app.settingsAt } : {}),
        ...(app.keywords.length ? { keywords: app.keywords } : {}),
        ...(app.consent ? { consent: app.consent } : {}),
        ...(app.store ? { store: app.store } : {}),
        installMethod: "builtin",
        capabilities: (app.capabilities ?? ["tool"]) as AppCapability[],
        dashboard: "builtin",
        singleton: true,
        ...(app.instanceWide === false ? {} : { instanceWide: true })
    };
}

/** What a manifest's nav needs from the app, whether the image carries it or the published catalog brings it. */
export interface NavSource {
    readonly id: string;
    readonly name: string;
    readonly href: string;
    readonly icon: LucideIcon;
    readonly nav: NonNullable<BundledApp["nav"]>;
}

/** The switcher entry a manifest's nav describes, with the entry it follows. */
export function navEntry(
    source: NavSource,
    categories: ReadonlySet<string>
): { entry: AppEntry; after?: string } {
    const { nav } = source;
    const entry: AppEntry = {
        id: nav.id ?? source.id,
        label: nav.label?.["en-US"] ?? source.name,
        description: nav.description?.["en-US"] ?? "",
        icon: source.icon,
        href: source.href,
        category: (categories.has(nav.category) ? nav.category : "work") as AppEntry["category"],
        // Checked against this dashboard's permissions by `appEntryFit` before a published entry gets here.
        permission: nav.permission as Permission,
        requiresApp: source.id,
        ...(nav.notificationGroups?.length
            ? { notificationGroups: nav.notificationGroups as NotificationGroup[] }
            : {}),
        ...(nav.favorites ? { favorites: true } : {})
    };
    return nav.after ? { entry, after: nav.after } : { entry };
}

/**
 * `core` with each of `extra` placed after the entry it names, or at the end
 * when that entry is not there. An entry may follow another one of `extra`.
 */
export function placeNavEntries(
    core: readonly AppEntry[],
    extra: readonly { entry: AppEntry; after?: string }[]
): AppEntry[] {
    const placed = [...core];
    let pending = [...extra];
    while (pending.length) {
        const next = pending.filter(
            (item) =>
                item.after &&
                !placed.some((entry) => entry.id === item.after) &&
                pending.some((other) => other.entry.id === item.after)
        );
        const ready = pending.filter((item) => !next.includes(item));
        if (!ready.length) {
            placed.push(...pending.map((item) => item.entry));
            break;
        }
        for (const item of ready) {
            const at = item.after ? placed.findIndex((entry) => entry.id === item.after) : -1;
            if (at === -1) placed.push(item.entry);
            else placed.splice(at + 1, 0, item.entry);
        }
        pending = next;
    }
    return placed;
}

/** An app's screens as the rail and search read them: labels in English, translated where drawn. */
export function navSections(sections: NonNullable<BundledApp["sections"]>): AppSection[] {
    return sections.map((section): AppSection => ({
        label: section.label["en-US"],
        href: section.path,
        icon: appIcon(section.icon),
        keywords: section.keywords.map((keyword) => keyword["en-US"]),
        ...(section.group ? { group: section.group } : {}),
        ...(section.permission ? { needs: section.permission as Permission } : {}),
        ...(section.requiresApp ? { requiresApp: section.requiresApp } : {}),
        ...(section.limitFeature ? { limitFeature: section.limitFeature } : {}),
        ...(section.hidden ? { hidden: true } : {})
    }));
}

/** The switcher entries of every bundled app with a nav. */
export function bundledNavEntries(
    categories: ReadonlySet<string>
): { entry: AppEntry; after?: string }[] {
    return BUNDLED_APPS.flatMap((app) =>
        app.nav
            ? [
                  navEntry(
                      {
                          id: app.id,
                          name: app.name["en-US"],
                          href: app.opensAt ?? `/x/${app.id}`,
                          icon: appIcon(app.icon),
                          nav: app.nav
                      },
                      categories
                  )
              ]
            : []
    );
}

/** Every bundled app's screens, by the switcher id they hang under; a screen that joins another rail is left out. */
export function bundledSections(): Record<string, AppSection[]> {
    return Object.fromEntries(
        BUNDLED_APPS.flatMap((app) => {
            const own = app.sections?.filter((section) => !section.rail) ?? [];
            return own.length ? [[app.nav?.id ?? app.id, navSections(own)]] : [];
        })
    );
}

/**
 * The screens bundled apps file into another app's rail (`rail` in the
 * manifest), by that rail. Each is shown only while its own app is installed,
 * whatever the manifest says, and carries its own words for its label.
 */
export function bundledRailSections(): Record<string, AppSection[]> {
    const joined: Record<string, AppSection[]> = {};
    for (const app of BUNDLED_APPS) {
        for (const section of app.sections ?? []) {
            if (!section.rail || section.rail === app.id) continue;
            const [entry] = navSections([{ ...section, requiresApp: app.id }]);
            if (entry) (joined[section.rail] ??= []).push({ ...entry, words: section.label });
        }
    }
    return joined;
}

/** A rail-joined screen's label in the reader's language, or undefined for one no bundled app declares. */
export function railSectionWord(english: string, locale: string): string | undefined {
    for (const app of BUNDLED_APPS) {
        const section = app.sections?.find((one) => one.rail && one.label["en-US"] === english);
        if (section) return section.label[locale] ?? english;
    }
    return undefined;
}

/** Every bundled app's parts with a rail of their own, "back" returning to the app. */
export function bundledSubapps(): AppSubapp[] {
    return BUNDLED_APPS.flatMap((app) =>
        (app.subapps ?? []).map((subapp): AppSubapp => ({
            id: subapp.id,
            label: subapp.label["en-US"],
            icon: appIcon(subapp.icon),
            base: subapp.base,
            parent: {
                label: app.nav?.label?.["en-US"] ?? app.name["en-US"],
                href: app.opensAt ?? `/x/${app.id}`
            },
            parentAppId: app.nav?.id ?? app.id,
            sections: navSections(subapp.sections)
        }))
    );
}

/** The bundled app with this id. */
export function bundledApp(id: string): BundledApp | undefined {
    return BUNDLED_APPS.find((app) => app.id === id);
}
