"use client";

/**
 * Device plugins: the store (Browse / Installed / Updates, search and
 * categories) and each plugin's own page, drawn from what the desktop app
 * answers (`lib/device-plugins-client`). Built from the marketplace's own store
 * pieces (`@polaris/ui/store-card`, `store-layout`), so it reads as the same
 * store. A plugin's settings are its manifest's declarative list, drawn with
 * Polaris's own controls - no plugin markup reaches this page.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatBytes, initialsInk, tintFor } from "@polaris/core";
import {
    ArrowDownUp,
    CircleCheck,
    CircleX,
    Loader2,
    Package,
    Trash2,
    TriangleAlert
} from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import {
    ChoiceThumbnails,
    ColorSettingControl,
    ImageSettingControl,
    THUMBNAIL_CHOICES
} from "./plugin-look";
import { StoreCard, StatusBadge, StorePreview } from "@polaris/ui/store-card";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import {
    OverflowMenu,
    StoreCardSkeletons,
    StoreFilters,
    StoreNoMatch,
    StoreSection,
    type OverflowEntry
} from "@polaris/ui/store-layout";
import {
    Badge,
    Button,
    cn,
    ControlSlider,
    Input,
    SegmentedControl,
    Select,
    settingType,
    sliderFormat,
    Skeleton,
    Switch,
    useToast
} from "@polaris/ui";
import {
    PLUGIN_CATEGORIES,
    applyPluginPageRequest,
    pluginHasPages,
    pluginPageCount,
    pluginReleases,
    pluginRequirements,
    pluginText,
    pluginGroupAnchor,
    pluginSettingAnchor,
    pluginSettingSections,
    readPluginSettingValues,
    sameSettingValue,
    readPluginsSnapshot,
    type PluginEntry,
    type PluginHostAction,
    type PluginManifest,
    type PluginPageRequest,
    type PluginSetting,
    type PluginSettingGroup,
    type PluginSettingValue,
    type PluginsSnapshot,
    type InstalledPlugin
} from "@polaris/core/device-plugins";
import {
    pluginListings,
    pluginOffer,
    usePlugins,
    usePluginSettings,
    changePluginPages,
    changePluginSettings,
    cachedPluginSettings,
    keepPluginSettings,
    useInstallPlugin,
    statusDetail,
    PERMISSION_KEY,
    type PluginListing,
    type PluginOffer,
    type PluginLive,
    type PluginsBridge,
    type PluginsState,
    usePluginFrame,
    usePluginLevels,
    usePluginLive,
    refusesStepLists
} from "@/lib/device-plugins-client";
import { pageIsDark } from "@/lib/page-theme";
import { OfficialSoftware } from "./official-software";
import { DialPicker } from "./dial-picker";
import { PluginProfiles } from "./plugin-profiles";
import { DiscordConnection } from "./discord-connection";
import { PluginActions, PluginOwnActionsContext, useDeviceActionOptions } from "./plugin-actions";
import { DeviceReplica, replicaLayout } from "./device-replica";
import { KnobPrograms } from "./knob-programs";
import { scopeFor } from "./device-programs";
import { PluginPageBar, pagePatch, pageView } from "./plugin-pages";
import type { AppScreenshot } from "@/lib/apps/app-screenshots";
import { ScreenshotGallery } from "@/app/(app)/apps/marketplace/[appId]/screenshot-gallery";
import {
    DetailBack,
    DetailFacts,
    DetailHeader,
    DetailReleases,
    DetailSection,
    Fact
} from "@/components/store-detail";
import { useOfficialChoice } from "./official-choice-dialog";
import { PluginSettingsTransfer } from "./plugin-settings-transfer";
import { pluginNavOf } from "./plugin-nav";
import { ActionStepsEditor } from "./action-steps-editor";
import { SeedPluginNav } from "@/components/rail-nav-seed";
import { pluginHref, type PluginNav } from "@/lib/apps";
import {
    pluginViewHeight,
    pluginViewHello,
    pluginViewUrl,
    readPluginViewMessage,
    readPluginViewReply,
    watchPluginViewLook,
    PLUGIN_VIEW_HEIGHT
} from "@/lib/device-plugin-view";

type Words = ReturnType<typeof useTranslations<"account">>;
type Tab = "browse" | "installed" | "updates";
type Category = "" | (typeof PLUGIN_CATEGORIES)[number];

function say(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(
        `plugins.${key}`,
        values
    );
}

function manifestOf(listing: PluginListing): PluginManifest | null {
    return listing.entry ?? listing.installed?.manifest ?? null;
}

/** The badge's short word for how a plugin runs, and the sentence its plugin said about the device, if any. */
function runLabel(
    t: Words,
    installed: InstalledPlugin,
    entry: PluginEntry | null,
    locale: string
): { status: string; label: string; detail?: string } {
    const run = installed.run;
    if ("status" in run && run.status && (run.state === "running" || run.state === "starting")) {
        const detail = statusDetail(
            run.status,
            [installed.manifest, entry],
            locale,
            (key, values) => say(t, key, values)
        );
        return {
            status:
                run.status.state === "connected"
                    ? "running"
                    : run.status.state === "error"
                      ? "failed"
                      : "idle",
            label: say(t, `status.${run.status.state}`),
            detail
        };
    }
    return {
        status:
            run.state === "running"
                ? "running"
                : run.state === "failed" || run.state === "missing"
                  ? "failed"
                  : "idle",
        label: say(t, `status.${run.state}`)
    };
}

function PluginIcon({ entry, size }: { entry: PluginEntry | null; size: number }) {
    const t = useTranslations("account");
    if (entry?.icon) {
        return (
            // eslint-disable-next-line @next/next/no-img-element -- a release asset, cached by the browser
            <img
                src={entry.icon}
                alt={say(t, "card.icon", { name: entry.name })}
                width={size}
                height={size}
                loading="lazy"
                className="shrink-0 rounded-md"
            />
        );
    }
    return (
        <span
            className="grid shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
            style={{ width: size, height: size }}
            aria-hidden
        >
            <Package style={{ width: size * 0.5, height: size * 0.5 }} />
        </span>
    );
}

/** The leading action for one plugin: install, its progress, update, configure, or why it cannot. */
function OfferButton({
    offer,
    href,
    onInstall,
    size = "sm"
}: {
    offer: PluginOffer;
    href: string;
    onInstall: () => void;
    size?: "sm" | "md";
}) {
    const t = useTranslations("account");
    switch (offer.kind) {
        case "install":
            return (
                <Button size={size} onClick={onInstall}>
                    {say(t, "card.install")}
                </Button>
            );
        case "installing":
            return (
                <Button size={size} disabled aria-busy>
                    <Loader2 className="size-4 animate-spin" />
                    {offer.updating
                        ? offer.percent === null
                            ? say(t, "card.updating")
                            : say(t, "card.updatingPercent", { percent: offer.percent })
                        : offer.percent === null
                          ? say(t, "card.preparing")
                          : say(t, "card.installing", { percent: offer.percent })}
                </Button>
            );
        case "update":
            return (
                <Button size={size} onClick={onInstall}>
                    {say(t, "card.update", { version: offer.version })}
                </Button>
            );
        case "installed":
            return (
                <Button asChild size={size}>
                    <Link href={href}>{say(t, "card.open")}</Link>
                </Button>
            );
        case "unavailable":
            return (
                <Badge className="text-muted-foreground">
                    {offer.reason === "platform"
                        ? say(t, "card.platform")
                        : say(t, "card.appVersion", { version: offer.needs })}
                </Badge>
            );
    }
}

/**
 * Install with its permissions read out first; a failure is said in a toast.
 * An update reads out only what it asks for that was not accepted before, the
 * one thing an automatic update never decides for the person.
 */
function useInstallFlow(
    bridge: PluginsBridge | null,
    snapshot: PluginsSnapshot | null
): [(entry: PluginEntry) => void, ReactNode] {
    const t = useTranslations("account");
    const locale = useLocale();
    const toast = useToast();
    const [confirm, element] = useConfirm();
    const install = useInstallPlugin(bridge);
    const platform = snapshot?.platform ?? null;
    const [offerOfficial, officialElement] = useOfficialChoice(bridge, platform);
    const start = (entry: PluginEntry) => {
        const installed = snapshot?.installed.find((item) => item.id === entry.id) ?? null;
        const updating = Boolean(installed?.update);
        const listed = updating
            ? entry.permissions.filter((permission) => !installed?.granted.includes(permission))
            : entry.permissions;
        // What the platform sets up for it reads as one more line; an update lists only what it adds.
        const had = new Set(
            installed?.manifest
                ? pluginRequirements(installed.manifest, platform).map((item) => item.key)
                : []
        );
        const requires = pluginRequirements(entry, platform).filter(
            (item) => !updating || !had.has(item.key)
        );
        const asks = [
            ...listed.map(
                (permission) => `- ${say(t, `permission.${PERMISSION_KEY[permission]}`)}`
            ),
            ...requires.map((requirement) => `- ${pluginText(requirement.label, locale)}`)
        ];
        const lead = updating
            ? asks.length > 0
                ? say(t, "update.added")
                : say(t, "update.noNew")
            : asks.length > 0
              ? say(t, "install.asks")
              : say(t, "install.none");
        const description = [lead, ...asks, ""].join("\n");
        void (async () => {
            if (!updating && (await offerOfficial(entry))) return;
            const ok = await confirm(
                updating
                    ? {
                          title: say(t, "update.title", {
                              name: entry.name,
                              version: entry.version
                          }),
                          description,
                          confirmLabel: say(t, "update.confirm")
                      }
                    : {
                          title: say(t, "install.title", { name: entry.name }),
                          description,
                          confirmLabel: say(t, "install.confirm")
                      }
            );
            if (!ok) return;
            const outcome = await install(
                entry,
                requires.map((item) => item.key)
            );
            if (!outcome.installed)
                toast.show({
                    title: say(
                        t,
                        `failure.${outcome.problem === "app-version" ? "appVersion" : outcome.problem}`
                    )
                });
            else if (!outcome.started) toast.show({ title: say(t, "failure.notStarted") });
        })();
    };
    return [
        start,
        <>
            {element}
            {officialElement}
        </>
    ];
}

/** The plugin itself, as Open reaches it: its General screen, with the rest in its own rail. */
function hrefOf(id: string): string {
    return pluginHref(id);
}

/** The plugin's store page, as Details reaches it, the way an app's Details opens its listing. */
function detailsHrefOf(id: string): string {
    return pluginHref(id, "details");
}

function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div
            className={cn(
                settingType.body,
                "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-muted-foreground"
            )}
        >
            <span className="min-w-0">{children}</span>
            {action}
        </div>
    );
}

function NotHere({ state }: { state: PluginsState }) {
    const t = useTranslations("account");
    if (state.kind === "browser") {
        return (
            <Notice
                action={
                    <Button asChild size="sm" variant="secondary">
                        <Link href="/account/downloads">{say(t, "page.download")}</Link>
                    </Button>
                }
            >
                {say(t, "page.browser")}
            </Notice>
        );
    }
    if (state.kind === "old-app") return <Notice>{say(t, "page.oldApp")}</Notice>;
    return null;
}

/** Uninstall one plugin, once the person confirms it in the page's own dialog. */
function useUninstall(
    bridge: PluginsBridge | null
): [(id: string, name: string) => void, ReactNode] {
    const t = useTranslations("account");
    const toast = useToast();
    const [confirm, element] = useConfirm();
    const start = (id: string, name: string) => {
        void (async () => {
            const ok = await confirm({
                title: say(t, "detail.uninstallTitle", { name }),
                description: say(t, "detail.uninstallBody"),
                confirmLabel: say(t, "detail.uninstall"),
                danger: true
            });
            if (!ok || !bridge) return;
            const done = await bridge.uninstall(id).catch(() => false);
            if (!done) toast.show({ title: say(t, "menu.uninstallFailed") });
        })();
    };
    return [start, element];
}

/**
 * The card's menu, as the Polaris apps' cards have it: its store page (Details), its
 * settings, the update, automatic updates, turning it off and uninstalling it.
 * Only what the desktop app can do; while it installs, what would race the
 * install is switched off with the reason. What the app offers to do for the
 * plugin (`InstalledPlugin.actions`) sits here too, as on the plugin's page.
 */
function pluginMenu(
    t: Words,
    {
        listing,
        snapshot,
        bridge,
        offer,
        href,
        name,
        locale,
        go,
        onInstall,
        onUninstall,
        onFailed
    }: {
        listing: PluginListing;
        snapshot: PluginsSnapshot;
        bridge: PluginsBridge;
        offer: PluginOffer;
        href: string;
        name: string;
        locale: string;
        go: (href: string) => void;
        onInstall: (entry: PluginEntry) => void;
        onUninstall: (id: string, name: string) => void;
        onFailed: (key: string) => void;
    }
): OverflowEntry[] {
    const entries: OverflowEntry[] = [
        {
            key: "details",
            label: say(t, "card.details"),
            onSelect: () => go(detailsHrefOf(listing.id))
        }
    ];
    const installed = listing.installed;
    if (!installed) return entries;
    const busy = offer.kind === "installing";
    const hint = busy ? say(t, "menu.busy") : undefined;
    if (installed.manifest)
        entries.push({
            key: "settings",
            label: say(t, "detail.settings"),
            onSelect: () => go(`${href}#settings`)
        });
    const entry = listing.entry;
    if (offer.kind === "update" && entry)
        entries.push({
            key: "update",
            label: say(t, "card.update", { version: offer.version }),
            onSelect: () => onInstall(entry)
        });
    const runAction = bridge.runAction;
    if (runAction) {
        for (const action of installed.actions) {
            entries.push({
                key: `action:${action.id}`,
                label: pluginText(action.label, locale),
                disabled: busy,
                hint,
                onSelect: () => void runAction(listing.id, action.id).catch(() => false)
            });
        }
    }
    const setAutoUpdate = bridge.setAutoUpdate;
    if (snapshot.autoUpdate !== null && setAutoUpdate) {
        const on = installed.autoUpdate ?? snapshot.autoUpdate;
        entries.push({
            key: "auto",
            label: on ? say(t, "menu.autoOff") : say(t, "menu.autoOn"),
            onSelect: () =>
                void setAutoUpdate(listing.id, !on)
                    .then((done) => {
                        if (!done) throw new Error("refused");
                    })
                    .catch(() => onFailed("auto.failed"))
        });
    }
    entries.push({
        key: "enabled",
        label: installed.enabled ? say(t, "menu.turnOff") : say(t, "menu.turnOn"),
        disabled: busy,
        hint,
        onSelect: () =>
            void bridge
                .setEnabled(listing.id, !installed.enabled)
                .then((done) => {
                    if (!done) throw new Error("refused");
                })
                .catch(() => onFailed("detail.toggleFailed"))
    });
    entries.push({
        key: "uninstall",
        label: say(t, "detail.uninstall"),
        danger: true,
        disabled: busy,
        hint,
        onSelect: () => onUninstall(listing.id, name)
    });
    return entries;
}

type Check =
    | { readonly kind: "idle" | "checking" | "failed" }
    | { readonly kind: "done"; readonly count: number };

/**
 * Look at the plugin list now instead of waiting for the next scheduled look
 * (the app keeps one for hours): "Checking..." while it looks, then what it
 * found. A newer version shows on its card as soon as the list arrives.
 */
function CheckForUpdates({ bridge }: { bridge: PluginsBridge }) {
    const t = useTranslations("account");
    const [check, setCheck] = useState<Check>({ kind: "idle" });
    const run = () => {
        if (check.kind === "checking") return;
        setCheck({ kind: "checking" });
        void (async () => {
            const outcome = await bridge.refresh().catch(() => "failed" as const);
            const read =
                outcome === "failed"
                    ? null
                    : readPluginsSnapshot(await bridge.get().catch(() => null));
            setCheck(
                read
                    ? { kind: "done", count: read.installed.filter((item) => item.update).length }
                    : { kind: "failed" }
            );
        })();
    };
    const checking = check.kind === "checking";
    const result =
        check.kind === "failed"
            ? say(t, "check.failed")
            : check.kind === "done"
              ? check.count > 0
                  ? say(t, "check.found", { count: check.count })
                  : say(t, "check.none")
              : "";
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
                className={cn(settingType.body, "min-w-0 text-muted-foreground")}
                role="status"
                aria-live="polite"
            >
                {result}
            </span>
            <Button
                size="sm"
                variant="secondary"
                onClick={run}
                disabled={checking}
                aria-busy={checking}
            >
                {checking ? <Loader2 className="size-4 animate-spin" /> : null}
                {checking ? say(t, "check.running") : say(t, "check.action")}
            </Button>
        </div>
    );
}

function PluginCard({
    listing,
    snapshot,
    bridge,
    onInstall,
    kind
}: {
    listing: PluginListing;
    snapshot: PluginsSnapshot;
    bridge: PluginsBridge;
    onInstall: (entry: PluginEntry) => void;
    kind?: string;
}) {
    const t = useTranslations("account");
    const router = useRouter();
    const toast = useToast();
    const locale = useLocale();
    const [uninstall, uninstallDialog] = useUninstall(bridge);
    const manifest = manifestOf(listing);
    if (!manifest) return null;
    const offer = pluginOffer(snapshot, listing.id, listing.entry);
    const run = listing.installed ? runLabel(t, listing.installed, listing.entry, locale) : null;
    const openHref = hrefOf(listing.id);
    // The card itself opens an installed plugin, as an installed app's card does; one not installed has only its store page.
    const href = listing.installed ? openHref : detailsHrefOf(listing.id);
    const tint = tintFor(listing.id);
    const entries = pluginMenu(t, {
        listing,
        snapshot,
        bridge,
        offer,
        href: openHref,
        name: manifest.name,
        locale,
        go: (to) => router.push(to),
        onInstall,
        onUninstall: uninstall,
        onFailed: (key) => toast.show({ title: say(t, key) })
    });
    return (
        <>
            <StoreCard
                preview={
                    <Link
                        href={href}
                        tabIndex={-1}
                        aria-hidden
                        className="block border-b border-border"
                    >
                        <StorePreview
                            name={manifest.name}
                            summary={manifest.summary}
                            mark={<PluginIcon entry={listing.entry} size={44} />}
                            tint={tint}
                            ink={initialsInk(tint)}
                            shot={null}
                            photo={listing.entry?.picture ?? null}
                            alt={say(t, "card.picture", { name: manifest.name })}
                        />
                    </Link>
                }
                mark={<PluginIcon entry={listing.entry} size={40} />}
                title={
                    <Link
                        href={href}
                        className="block truncate font-medium hover:underline"
                        title={manifest.name}
                    >
                        {manifest.name}
                    </Link>
                }
                byline={say(t, "card.by", { publisher: manifest.publisher })}
                summary={manifest.summary}
                badges={
                    <>
                        {kind ? (
                            <Badge className="border-primary/40 text-primary">{kind}</Badge>
                        ) : null}
                        <Badge>{say(t, `category.${manifest.category}`)}</Badge>
                    </>
                }
                status={run ? <StatusBadge status={run.status} label={run.label} /> : null}
                actions={
                    <>
                        <OfferButton
                            offer={offer}
                            href={openHref}
                            onInstall={() => listing.entry && onInstall(listing.entry)}
                        />
                        <OverflowMenu
                            label={say(t, "card.more", { name: manifest.name })}
                            entries={entries}
                        />
                    </>
                }
            />
            {uninstallDialog}
        </>
    );
}

export function PluginsStore() {
    const t = useTranslations("account");
    const state = usePlugins();
    const [tab, setTab] = useState<Tab>("browse");
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState<Category>("");
    const snapshot = state.kind === "ready" ? state.snapshot : null;
    const [startInstall, installDialog] = useInstallFlow(
        state.kind === "ready" || state.kind === "loading" ? state.bridge : null,
        snapshot
    );
    const listings = useMemo(() => (snapshot ? pluginListings(snapshot) : []), [snapshot]);
    const needle = query.trim().toLowerCase();
    const shown = listings.filter((listing) => {
        const manifest = manifestOf(listing);
        if (!manifest) return false;
        if (tab === "installed" && !listing.installed) return false;
        if (tab === "updates" && !listing.installed?.update) return false;
        if (category && manifest.category !== category) return false;
        return (
            !needle ||
            `${manifest.name} ${manifest.publisher} ${manifest.summary}`
                .toLowerCase()
                .includes(needle)
        );
    });
    const updates = listings.filter((listing) => listing.installed?.update).length;

    let body: ReactNode;
    if (state.kind === "browser" || state.kind === "old-app") body = <NotHere state={state} />;
    else if (!snapshot || state.kind !== "ready") {
        body = (
            <StoreSection label={say(t, `tabs.${tab}`)}>
                <StoreCardSkeletons />
            </StoreSection>
        );
    } else if (shown.length > 0) {
        body = (
            <StoreSection label={say(t, `tabs.${tab}`)}>
                {shown.map((listing) => (
                    <PluginCard
                        key={listing.id}
                        listing={listing}
                        snapshot={snapshot}
                        bridge={state.bridge}
                        onInstall={startInstall}
                    />
                ))}
            </StoreSection>
        );
    } else if (needle || category)
        body = <StoreNoMatch>{say(t, "empty.noMatch", { query: query.trim() })}</StoreNoMatch>;
    else if (tab === "installed") body = <StoreNoMatch>{say(t, "empty.installed")}</StoreNoMatch>;
    else if (tab === "updates") body = <StoreNoMatch>{say(t, "empty.updates")}</StoreNoMatch>;
    else
        body = (
            <StoreNoMatch>
                {snapshot.catalog ? say(t, "empty.catalog") : say(t, "empty.offline")}
            </StoreNoMatch>
        );

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                    value={tab}
                    onValueChange={(value: string) => setTab(value as Tab)}
                    aria-label={say(t, "page.title")}
                    options={[
                        { value: "browse", label: say(t, "tabs.browse") },
                        { value: "installed", label: say(t, "tabs.installed") },
                        {
                            value: "updates",
                            label:
                                updates > 0
                                    ? `${say(t, "tabs.updates")} (${updates})`
                                    : say(t, "tabs.updates")
                        }
                    ]}
                />
                {state.kind === "ready" || state.kind === "loading" ? (
                    <CheckForUpdates bridge={state.bridge} />
                ) : null}
            </div>
            <StoreFilters
                query={query}
                onQueryChange={setQuery}
                category={category}
                onCategoryChange={setCategory}
                categories={[
                    { value: "" as Category, label: say(t, "category.all") },
                    ...PLUGIN_CATEGORIES.map((value) => ({
                        value,
                        label: say(t, `category.${value}`)
                    }))
                ]}
                words={{
                    search: say(t, "filters.search"),
                    categories: say(t, "filters.categories")
                }}
            />
            {snapshot && snapshot.installed.length > 0 && state.kind === "ready" ? (
                <AutoUpdateRow bridge={state.bridge} snapshot={snapshot} id={null} />
            ) : null}
            {body}
            {installDialog}
        </div>
    );
}

/**
 * The plugins as the Marketplace lists them, on a shelf of their own after the
 * apps: the same cards and install flow as the store above, each marked as an
 * plugin. Outside the desktop app there is nothing to install them with, so the
 * shelf says so and offers the app. A search or category that leaves none hides it.
 */
export function PluginsShelf({
    query,
    category,
    byName,
    label,
    kind
}: {
    query: string;
    category: string;
    byName: boolean;
    label: string;
    kind: string;
}) {
    const t = useTranslations("account");
    const locale = useLocale();
    const state = usePlugins();
    const snapshot = state.kind === "ready" ? state.snapshot : null;
    const [startInstall, installDialog] = useInstallFlow(
        state.kind === "ready" || state.kind === "loading" ? state.bridge : null,
        snapshot
    );
    const needle = query.trim().toLocaleLowerCase(locale);
    const shown = useMemo(() => {
        const listed = (snapshot ? pluginListings(snapshot) : []).filter((listing) => {
            const manifest = manifestOf(listing);
            if (!manifest || (category && manifest.category !== category)) return false;
            return (
                !needle ||
                `${manifest.name} ${manifest.publisher} ${manifest.summary}`
                    .toLocaleLowerCase(locale)
                    .includes(needle)
            );
        });
        return byName
            ? listed.sort((a, b) =>
                  (manifestOf(a)?.name ?? "").localeCompare(manifestOf(b)?.name ?? "", locale)
              )
            : listed;
    }, [snapshot, category, needle, byName, locale]);

    let body: ReactNode;
    if (state.kind === "browser" || state.kind === "old-app") {
        if (needle || category) return null;
        body = (
            <div className="col-span-full min-w-0">
                <NotHere state={state} />
            </div>
        );
    } else if (!snapshot || state.kind !== "ready") {
        body = <StoreCardSkeletons />;
    } else if (shown.length === 0) {
        if (needle || category || snapshot.catalog) return null;
        body = (
            <div className="col-span-full min-w-0">
                <Notice>{say(t, "empty.offline")}</Notice>
            </div>
        );
    } else
        body = shown.map((listing) => (
            <PluginCard
                key={listing.id}
                listing={listing}
                snapshot={snapshot}
                bridge={state.bridge}
                onInstall={startInstall}
                kind={kind}
            />
        ));

    return (
        <>
            <StoreSection label={label}>{body}</StoreSection>
            {installDialog}
        </>
    );
}

/**
 * Whether updates go in by themselves: for every plugin (`id` null) or one.
 * Drawn only by an app that keeps the setting; an older one puts none in.
 */
function AutoUpdateRow({
    bridge,
    snapshot,
    id
}: {
    bridge: PluginsBridge;
    snapshot: PluginsSnapshot;
    id: string | null;
}) {
    const t = useTranslations("account");
    const toast = useToast();
    const own =
        id === null
            ? null
            : (snapshot.installed.find((item) => item.id === id)?.autoUpdate ?? null);
    const held = own ?? snapshot.autoUpdate;
    const [shown, setShown] = useState<boolean | null>(null);
    useEffect(() => setShown(null), [held]);
    const setAutoUpdate = bridge.setAutoUpdate;
    if (snapshot.autoUpdate === null || !setAutoUpdate) return null;
    const checked = shown ?? held ?? true;
    const change = (value: boolean) => {
        if (value === checked) return;
        setShown(value);
        void setAutoUpdate(id, value)
            .then((done) => {
                if (!done) throw new Error("refused");
            })
            .catch(() => {
                setShown(null);
                toast.show({ title: say(t, "auto.failed") });
            });
    };
    const label = id === null ? say(t, "auto.all") : say(t, "auto.one");
    return (
        <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0">
                <p className={cn(settingType.body, "truncate font-medium")}>{label}</p>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {say(t, "auto.hint")}
                </p>
            </div>
            <Switch checked={checked} onChange={change} aria-label={label} />
        </div>
    );
}

type SettingProps = {
    setting: PluginSetting;
    value: PluginSettingValue;
    locale: string;
    onChange: (value: PluginSettingValue) => void;
};

/** One declared setting's control: Polaris's own for its kind, never a plugin's markup. */
function SettingControl({
    setting,
    value,
    locale,
    onChange,
    width
}: SettingProps & { width: string }) {
    const extraActions = useDeviceActionOptions();
    const label = pluginText(setting.label, locale);
    let control: ReactNode;
    switch (setting.kind) {
        case "toggle":
            control = <Switch checked={value === true} onChange={onChange} aria-label={label} />;
            break;
        case "choice":
            if (THUMBNAIL_CHOICES.has(setting.key)) {
                control = (
                    <ChoiceThumbnails
                        settingKey={setting.key}
                        value={typeof value === "string" ? value : setting.default}
                        label={label}
                        options={setting.options.map((option) => ({
                            value: option.value,
                            label: pluginText(option.label, locale)
                        }))}
                        onChange={onChange}
                    />
                );
                break;
            }
            control = (
                <Select
                    value={typeof value === "string" ? value : setting.default}
                    onValueChange={onChange}
                    aria-label={label}
                    className={width}
                    options={setting.options.map((option) => ({
                        value: option.value,
                        label: pluginText(option.label, locale)
                    }))}
                />
            );
            break;
        case "range":
            control = (
                <ControlSlider
                    className={width}
                    value={typeof value === "number" ? value : setting.default}
                    min={setting.min}
                    max={setting.max}
                    step={setting.step}
                    label={label}
                    format={sliderFormat(setting.unit, locale)}
                    onCommit={onChange}
                />
            );
            break;
        case "action":
            control = (
                <ActionStepsEditor
                    value={value}
                    extra={extraActions}
                    label={label}
                    className={width}
                    onChange={onChange}
                />
            );
            break;
        case "color":
            control = (
                <ColorSettingControl
                    setting={setting}
                    value={value}
                    label={label}
                    onChange={onChange}
                    width={width}
                />
            );
            break;
        case "image":
            control = (
                <ImageSettingControl
                    setting={setting}
                    value={value}
                    label={label}
                    onChange={onChange}
                    width={width}
                />
            );
            break;
        case "text":
            if (setting.picker === "polarisDial") {
                control = (
                    <DialPicker
                        value={typeof value === "string" ? value : setting.default}
                        label={label}
                        onChange={onChange}
                        className={width}
                    />
                );
                break;
            }
            control = (
                <TextSettingControl
                    setting={setting}
                    value={value}
                    label={label}
                    onChange={onChange}
                    width={width}
                />
            );
            break;
    }
    return control;
}

/** A typed line, kept on leaving the field or Enter rather than on every key, so one name is one write. */
function TextSettingControl({
    setting,
    value,
    label,
    onChange,
    width
}: {
    setting: Extract<PluginSetting, { kind: "text" }>;
    value: PluginSettingValue;
    label: string;
    onChange: (value: PluginSettingValue) => void;
    width: string;
}) {
    const stored = typeof value === "string" ? value : setting.default;
    const [draft, setDraft] = useState(stored);
    useEffect(() => setDraft(stored), [stored]);
    const commit = () => {
        // The same rule the stored value is read with: no control characters, trimmed, at most maxLength.
        const next = draft
            .replace(/[\u0000-\u001f\u007f]/g, "")
            .trim()
            .slice(0, setting.maxLength);
        setDraft(next);
        if (next !== stored) onChange(next);
    };
    return (
        <Input
            type={setting.secret ? "password" : "text"}
            value={draft}
            maxLength={setting.maxLength}
            aria-label={label}
            autoComplete="off"
            spellCheck={false}
            className={width}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === "Enter") commit();
            }}
        />
    );
}

/** One declared setting as a row: its name and hint, then its control. */
function SettingRow(props: SettingProps) {
    const label = pluginText(props.setting.label, props.locale);
    const hint = props.setting.hint ? pluginText(props.setting.hint, props.locale) : null;
    return (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1 basis-48">
                <p className={cn(settingType.body, "truncate font-medium")} title={label}>
                    {label}
                </p>
                {hint ? <p className={settingType.hint}>{hint}</p> : null}
            </div>
            <SettingControl {...props} width="w-full sm:w-48" />
        </div>
    );
}

/** A titled group of settings, as rows. */
type GroupNote = NonNullable<PluginLive["notes"]>[number];

const NOTE_TONE: Record<GroupNote["tone"], { icon: typeof CircleCheck; className: string }> = {
    ok: { icon: CircleCheck, className: "text-success" },
    busy: { icon: Loader2, className: "text-muted-foreground [&>svg]:animate-spin" },
    warn: { icon: TriangleAlert, className: "text-warning" },
    error: { icon: CircleX, className: "text-danger" }
};

/** What the running plugin says about a group now (a connection it keeps, say), live. */
function GroupNoteLine({ note }: { note: GroupNote }) {
    const tone = NOTE_TONE[note.tone];
    const Icon = tone.icon;
    return (
        <p
            role="status"
            className={cn(settingType.hint, "flex min-w-0 items-start gap-1.5", tone.className)}
        >
            <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{note.text}</span>
        </p>
    );
}

/** A screen's own title, under the plugin's name in the rail. */
function ScreenTitle({
    title,
    hint = null,
    note = null
}: {
    title: string;
    hint?: string | null;
    note?: GroupNote | null;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <h1 className="break-words text-[1.0625rem] font-semibold tracking-tight">{title}</h1>
            {hint ? <p className={cn(settingType.body, "text-muted-foreground")}>{hint}</p> : null}
            {note ? <GroupNoteLine note={note} /> : null}
        </div>
    );
}

/** Settings as rows: the loose ones on General, or one group as its own screen, titled. */
function SettingGroup({
    group,
    locale,
    note = null,
    children
}: {
    group: PluginSettingGroup | null;
    locale: string;
    note?: GroupNote | null;
    children: ReactNode;
}) {
    if (!group)
        return <div className="flex min-w-0 flex-col divide-y divide-border">{children}</div>;
    return (
        <section
            id={pluginGroupAnchor(group.key)}
            className="flex min-w-0 scroll-mt-24 flex-col gap-2"
            aria-label={pluginText(group.label, locale)}
        >
            <ScreenTitle
                title={pluginText(group.label, locale)}
                hint={group.hint ? pluginText(group.hint, locale) : null}
                note={note}
            />
            <div className="flex min-w-0 flex-col divide-y divide-border">{children}</div>
        </section>
    );
}

/** Which part of a plugin's settings a screen draws. */
type SettingsPart = { kind: "general" } | { kind: "group"; key: string } | { kind: "transfer" };

/** The settings, changed at once on the page and put back when the app refuses. */
function PluginSettings({
    bridge,
    manifest,
    part,
    appVersion
}: {
    bridge: PluginsBridge;
    manifest: PluginManifest;
    part: SettingsPart;
    /** The desktop app's version: only one older than step lists is told to update when it refuses a list. */
    appVersion: string;
}) {
    const t = useTranslations("account");
    const locale = useLocale();
    const toast = useToast();
    // What was kept from the last visit draws at once; the app's answer replaces it only when it differs.
    const values = usePluginSettings(bridge, manifest);
    const live = usePluginLive(bridge, manifest.id);
    const levels = usePluginLevels(bridge, manifest.id);
    const frame = usePluginFrame(bridge, manifest.id);
    const setValues = (next: Record<string, PluginSettingValue>) =>
        changePluginSettings(manifest.id, manifest.version, next);
    // The kept values as they are now: a change made after another one awaited reads what that one left, not this render's.
    const current = (): Record<string, PluginSettingValue> =>
        cachedPluginSettings(manifest.id, manifest.version) ?? values ?? {};
    const ownActions = useMemo(
        () =>
            (manifest.actions ?? []).map((action) => ({
                value: action.value,
                label: pluginText(action.label, locale),
                held: action.held === true
            })),
        [manifest.actions, locale]
    );
    // The page picked above the keys; until one is, the page the device is on.
    const [picked, setPicked] = useState<number | null>(null);

    // A search result names one setting or group (`#setting-<key>`, `#group-<key>`); they are drawn only once the values arrive.
    const loaded = values !== null;
    useEffect(() => {
        if (!loaded) return;
        const id = decodeURIComponent(window.location.hash.slice(1));
        if (id) document.getElementById(id)?.scrollIntoView({ block: "center" });
    }, [loaded]);

    const layout = replicaLayout(manifest);
    const onDevice = (group: PluginSettingGroup | null) =>
        layout !== null && group !== null && (group.look === "dials" || group.look === "buttons");
    // General draws the settings in no group; a group's screen draws that group.
    const sections = pluginSettingSections(manifest).filter(({ group }) =>
        part.kind === "general"
            ? group === null
            : part.kind === "group"
              ? group?.key === part.key
              : false
    );

    if (manifest.settings.length === 0)
        return part.kind === "general" ? (
            <p className={cn(settingType.body, "text-muted-foreground")}>
                {say(t, "detail.noSettings")}
            </p>
        ) : null;
    // General draws the whole device when the plugin declares one, so every control is edited from the first screen.
    const deviceOnGeneral = part.kind === "general" && layout !== null;
    if (part.kind === "general" && sections.length === 0 && !deviceOnGeneral) return null;
    // Only a first visit waits (later ones draw the kept values at once); a device's drawing is tall, so its wait is too, and nothing jumps when it lands.
    if (!values)
        return (
            <Skeleton
                className={cn(
                    "w-full",
                    deviceOnGeneral || sections.some(({ group }) => onDevice(group))
                        ? "h-[28rem]"
                        : "h-24"
                )}
            />
        );

    /**
     * Several settings at once (a swap on the device is two), saved one after
     * another; when the app refuses one, the ones it took are put back too.
     */
    const change = (patch: Record<string, PluginSettingValue>) => {
        const before = current();
        const keys = Object.keys(patch).filter(
            (key) => !sameSettingValue(before[key] ?? null, patch[key] ?? null)
        );
        if (keys.length === 0) return;
        setValues({ ...before, ...patch });
        const taken: string[] = [];
        void keys
            .reduce<Promise<unknown>>(
                (previous, key) =>
                    previous.then(async () => {
                        const after = await bridge.setSetting(manifest.id, key, patch[key] ?? null);
                        if (!after)
                            throw new Error(
                                Array.isArray(patch[key]) && refusesStepLists(appVersion)
                                    ? "lists"
                                    : "refused"
                            );
                        taken.push(key);
                        return after;
                    }),
                Promise.resolve(null)
            )
            .then((after) =>
                keepPluginSettings(
                    manifest.id,
                    manifest.version,
                    readPluginSettingValues(manifest.settings, after)
                )
            )
            .catch((error: unknown) => {
                for (const key of taken)
                    void bridge.setSetting(manifest.id, key, before[key] ?? null).catch(() => null);
                setValues(before);
                const lists = error instanceof Error && error.message === "lists";
                toast.show({ title: say(t, lists ? "steps.update" : "detail.saveFailed") });
            });
    };

    // A device with pages: the keys drawn are the picked page's, and a change lands on that page's own keys.
    const paged =
        pluginHasPages(manifest.settings) &&
        (deviceOnGeneral ||
            sections.some(({ settings }) => settings.some((setting) => setting.paged === true)));
    const count = pluginPageCount(values);
    const pageNo = paged
        ? Math.min(Math.max(picked ?? (live?.page ? live.page.index + 1 : 1), 1), count)
        : 1;
    const view = paged ? pageView(manifest.settings, values, pageNo) : values;
    const pageChange = (patch: Record<string, PluginSettingValue>) =>
        change(paged ? pagePatch(manifest.settings, patch, pageNo) : patch);
    // The replica draws the picked page itself, so the device's own page moves nothing under it.
    const shownLive =
        paged && live?.page ? { ...live, page: { ...live.page, slots: undefined } } : live;

    /** Applied here at once, then by the app; its answer replaces it, a refusal puts it back. */
    const changePages = async (request: PluginPageRequest): Promise<string | null> => {
        const before = current();
        const guess = applyPluginPageRequest(manifest.settings, before, request);
        const pickedBefore = picked;
        if (guess.ok) {
            setValues(guess.values);
            setPicked(guess.page);
        }
        const answer = await changePluginPages(bridge, manifest.id, request);
        if (answer.ok) {
            changePluginSettings(
                manifest.id,
                manifest.version,
                readPluginSettingValues(manifest.settings, answer.values)
            );
            setPicked(answer.page);
            return null;
        }
        setValues(before);
        setPicked(pickedBefore);
        const reason = say(t, `pages.error.${answer.error}`);
        if (request.op !== "page-rename") toast.show({ title: reason });
        return reason;
    };

    if (part.kind === "transfer")
        return (
            <PluginSettingsTransfer
                bridge={bridge}
                manifest={manifest}
                values={values}
                onChange={change}
                onPages={changePages}
            />
        );

    return (
        <PluginOwnActionsContext.Provider value={ownActions}>
            <div className="flex min-w-0 flex-col gap-5">
                {paged ? (
                    <PluginPageBar
                        values={values}
                        page={pageNo}
                        onSelect={setPicked}
                        onRequest={changePages}
                    />
                ) : null}
                {deviceOnGeneral && layout ? (
                    <DeviceReplica
                        manifest={manifest}
                        layout={layout}
                        values={view}
                        live={shownLive}
                        levels={levels}
                        frame={frame}
                        locale={locale}
                        onChange={pageChange}
                        control={(setting) => (
                            <SettingControl
                                setting={setting}
                                value={view[setting.key] ?? null}
                                locale={locale}
                                onChange={(value) => pageChange({ [setting.key]: value })}
                                width="w-full"
                            />
                        )}
                    />
                ) : null}
                {sections.map(({ group, settings }) => {
                    if (onDevice(group) && group && layout) {
                        // The knobs and the buttons are one device: each one's screen draws all of it, with its own controls selected first.
                        return (
                            <div key="device" className="flex min-w-0 flex-col gap-4">
                                <ScreenTitle
                                    title={pluginText(group.label, locale)}
                                    hint={group.hint ? pluginText(group.hint, locale) : null}
                                    note={
                                        live?.notes?.find((item) => item.group === group.key) ??
                                        null
                                    }
                                />
                                <DeviceReplica
                                    focus={group.key}
                                    manifest={manifest}
                                    layout={layout}
                                    values={view}
                                    live={shownLive}
                                    levels={levels}
                                    frame={frame}
                                    locale={locale}
                                    onChange={pageChange}
                                    control={(setting) => (
                                        <SettingControl
                                            setting={setting}
                                            value={view[setting.key] ?? null}
                                            locale={locale}
                                            onChange={(value) =>
                                                pageChange({ [setting.key]: value })
                                            }
                                            width="w-full"
                                        />
                                    )}
                                />
                            </div>
                        );
                    }
                    return (
                        <SettingGroup
                            key={group?.key ?? ""}
                            group={group}
                            locale={locale}
                            note={
                                group
                                    ? (live?.notes?.find((item) => item.group === group.key) ??
                                      null)
                                    : null
                            }
                        >
                            {group?.key === "programs" && layout
                                ? layout.knobs.map((_, index) => {
                                      const action = view[`knob${index + 1}`];
                                      const scope = scopeFor(
                                          typeof action === "string" ? action : "",
                                          index
                                      );
                                      const programs = settings.find(
                                          (setting) => setting.key === "programs"
                                      );
                                      if (!scope || programs?.kind !== "text") return null;
                                      return (
                                          <KnobPrograms
                                              key={`knob-${index}`}
                                              scope={scope}
                                              text={
                                                  typeof view.programs === "string"
                                                      ? view.programs
                                                      : String(programs.default ?? "")
                                              }
                                              live={live}
                                              limit={programs.maxLength}
                                              onChange={(text) => pageChange({ programs: text })}
                                          />
                                      );
                                  })
                                : null}
                            {settings.map((setting) => (
                                <div
                                    key={setting.key}
                                    id={pluginSettingAnchor(setting.key)}
                                    className="min-w-0 scroll-mt-24"
                                >
                                    <SettingRow
                                        setting={setting}
                                        value={view[setting.key] ?? null}
                                        locale={locale}
                                        onChange={(value) => pageChange({ [setting.key]: value })}
                                    />
                                </div>
                            ))}
                        </SettingGroup>
                    );
                })}
            </div>
        </PluginOwnActionsContext.Provider>
    );
}

/** Each view's last reported height, for the tab's lifetime. */
const viewHeights = new Map<string, number>();

/**
 * The plugin's own view, for what its declared settings cannot draw (a preview,
 * never a control: those are declared settings, drawn below it). A frame
 * with scripts and nothing else (no same origin, so it reaches neither this
 * page nor its storage), served by the app from the installed package. It gets
 * the page's tokens, theme and locale when it is ready and again whenever one
 * of them changes while it is open, and every call it makes is read here and
 * judged by the app. It has no edge and no scrollbar of its own: its height is
 * the one it reports, so it reads as part of this page.
 */
export function PluginView({
    bridge,
    manifest,
    view
}: {
    bridge: PluginsBridge;
    manifest: PluginManifest;
    view: string;
}) {
    const t = useTranslations("account");
    const locale = useLocale();
    const frame = useRef<HTMLIFrameElement>(null);
    // The height it last reported, so it opens at its size instead of growing into it.
    const [height, setHeight] = useState<number>(
        () => viewHeights.get(manifest.id) ?? PLUGIN_VIEW_HEIGHT.min * 2
    );
    const viewCall = bridge.viewCall;
    // The hello is built from the latest locale, and sent again only when it differs
    // from the last one the view got, so an unrelated class on the root reaches nobody.
    const localeNow = useRef(locale);
    const ready = useRef(false);
    const lastHello = useRef("");
    const sendHello = useCallback((force: boolean) => {
        const target = frame.current?.contentWindow;
        if (!target || !ready.current) return;
        const hello = pluginViewHello(
            localeNow.current,
            pageIsDark(),
            getComputedStyle(document.documentElement)
        );
        const said = JSON.stringify(hello);
        if (!force && said === lastHello.current) return;
        lastHello.current = said;
        target.postMessage(hello, "*");
    }, []);

    useEffect(() => watchPluginViewLook(() => sendHello(false)), [sendHello]);
    useEffect(() => {
        localeNow.current = locale;
        sendHello(false);
    }, [locale, sendHello]);

    // Settings changed elsewhere (the list below, another window) reach an open view: it shares
    // the one kept copy the list draws from (`usePluginSettings`), so no read of its own.
    const values = usePluginSettings(bridge, manifest);
    const valuesNow = useRef(values);
    valuesNow.current = values;
    const lastSettings = useRef("");
    const sendSettings = useCallback(() => {
        const target = frame.current?.contentWindow;
        const current = valuesNow.current;
        if (!current || !target || !ready.current) return;
        const said = JSON.stringify(current);
        if (said === lastSettings.current) return;
        lastSettings.current = said;
        target.postMessage({ type: "settings", values: current }, "*");
    }, []);
    useEffect(() => sendSettings(), [values, sendSettings]);

    useEffect(() => {
        if (!viewCall) return;
        const target = () => frame.current?.contentWindow ?? null;
        const post = (message: unknown) => target()?.postMessage(message, "*");
        const heard = (event: MessageEvent) => {
            // Only its own frame; a sandboxed frame's origin is "null".
            if (!target() || event.source !== target()) return;
            const message = readPluginViewMessage(event.data);
            if (!message) return;
            if (message.type === "ready") {
                // A view that reloads says ready again, and gets the whole hello again.
                ready.current = true;
                lastSettings.current = "";
                sendHello(true);
                sendSettings();
                return;
            }
            if (message.type === "resize") {
                const next = pluginViewHeight(message.height);
                viewHeights.set(manifest.id, next);
                setHeight(next);
                return;
            }
            void viewCall(manifest.id, message.method, message.params)
                .then(readPluginViewReply, () => readPluginViewReply(null))
                .then((reply) => post({ type: "reply", id: message.id, ...reply }));
        };
        window.addEventListener("message", heard);
        return () => window.removeEventListener("message", heard);
    }, [viewCall, manifest.id, sendHello, sendSettings]);

    if (!viewCall) return null;
    return (
        <iframe
            ref={frame}
            src={pluginViewUrl(manifest.id, view)}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            title={say(t, "detail.view", { name: manifest.name })}
            scrolling="no"
            className="block w-full min-w-0 border-0 bg-transparent"
            style={{ height }}
        />
    );
}

/** Runs what the app offers to do for a plugin; one at a time, the snapshot that follows says how it went. */
function useHostAction(bridge: PluginsBridge | null): {
    running: string | null;
    run: (id: string, action: string, failed?: () => void) => void;
} {
    const [running, setRunning] = useState<string | null>(null);
    const run = (id: string, action: string, failed?: () => void) => {
        setRunning(action);
        void (bridge?.runAction?.(id, action) ?? Promise.resolve(false))
            .catch(() => false)
            .then((done) => {
                if (done !== true) failed?.();
            })
            .finally(() => setRunning(null));
    };
    return { running, run };
}

/**
 * The host actions that close the device's own vendor program (desktop
 * `plugins/collision.ts`): `useInPolaris` while it holds the device,
 * `closeVendorApp` while it runs beside Polaris' driver and resets app
 * volumes. The page words them itself and asks first; any other action is
 * drawn in the words it comes with.
 */
const VENDOR_ACTIONS: Readonly<
    Record<
        string,
        {
            label: string;
            detail: string;
            title: string;
            body: string;
            confirm: string;
            failed: string;
        }
    >
> = {
    useInPolaris: {
        label: "hostAction.useInPolaris.label",
        detail: "hostAction.useInPolaris.detail",
        title: "hostAction.useInPolaris.title",
        body: "hostAction.useInPolaris.body",
        confirm: "hostAction.useInPolaris.confirm",
        failed: "hostAction.useInPolaris.failed"
    },
    closeVendorApp: {
        label: "hostAction.closeVendorApp.label",
        detail: "hostAction.closeVendorApp.detail",
        title: "hostAction.closeVendorApp.title",
        body: "hostAction.closeVendorApp.body",
        confirm: "hostAction.closeVendorApp.confirm",
        failed: "hostAction.closeVendorApp.failed"
    }
};

/** What the host action reads as: the page's own words for one it knows, the action's otherwise. */
function hostActionWords(
    t: Words,
    action: PluginHostAction,
    locale: string
): { label: string; detail: string | null } {
    const vendor = Object.hasOwn(VENDOR_ACTIONS, action.id) ? VENDOR_ACTIONS[action.id] : undefined;
    if (vendor) {
        const app = action.subject ?? say(t, "official.appName");
        return { label: say(t, vendor.label, { app }), detail: say(t, vendor.detail, { app }) };
    }
    return {
        label: pluginText(action.label, locale),
        detail: action.detail ? pluginText(action.detail, locale) : null
    };
}

/** A catalog screenshot as the store's gallery takes one: the same picture in both themes and on a phone. */
function galleryShot(url: string): AppScreenshot {
    const one = { desktop: url, mobile: url };
    return { dark: one, light: one };
}

/** The operating systems a plugin ships for, from its packages (or, before it is listed, its manifest's entries), in a fixed order. */
const PLATFORM_FAMILIES = ["windows", "macos", "linux"] as const;
type PlatformFamily = (typeof PLATFORM_FAMILIES)[number];

function familyOf(platform: string): PlatformFamily | null {
    if (platform.startsWith("win32-")) return "windows";
    if (platform.startsWith("darwin-")) return "macos";
    if (platform.startsWith("linux-")) return "linux";
    return null;
}

function platformFamilies(manifest: PluginManifest, entry: PluginEntry | null): PlatformFamily[] {
    const shipped = Object.entries(entry ? entry.packages : manifest.entries)
        .filter(([, value]) => Boolean(value))
        .map(([platform]) => familyOf(platform));
    return PLATFORM_FAMILIES.filter((family) => shipped.includes(family));
}

/** The devices it drives, by the names its claims give them, each once. */
function deviceNames(manifest: PluginManifest): string[] {
    return [...new Set(manifest.claims.map((claim) => claim.name))];
}

/**
 * One plugin, in either of the two pages a Polaris app has: `open` is the
 * plugin itself (Open on its card) - its device status, what the app offers to
 * do for it, turning it on and off, and its settings; `details` is its store
 * page (Details on its card), laid out as an app's listing is
 * (`components/store-detail`): the header with its status, the row of what can
 * be done with it - Open, install or update, its settings, uninstalling it -
 * then its screenshots, What's new one version at a time, the permissions it
 * asks for, and the Information list. A plugin that is not installed has
 * nothing to open, so its Open address draws the store page.
 */
/** One of an installed plugin's screens besides General and Details, each its own address. */
export type PluginScreenPart =
    | { kind: "general" }
    | { kind: "group"; key: string }
    | { kind: "profiles" }
    | { kind: "actions" }
    | { kind: "transfer" }
    | { kind: "official" };

/** A screen of an installed plugin other than General: one group of its settings, or one of the screens every plugin has. */
function PluginPartScreen({
    id,
    part,
    bridge,
    installed,
    nav,
    appVersion
}: {
    id: string;
    part: Exclude<PluginScreenPart, { kind: "general" }>;
    bridge: PluginsBridge;
    installed: InstalledPlugin;
    nav: PluginNav;
    appVersion: string;
}) {
    const t = useTranslations("account");
    const manifest = installed.manifest;
    const missing = (
        <Notice
            action={
                <Button asChild size="sm" variant="secondary">
                    <Link href={hrefOf(id)}>{say(t, "section.general")}</Link>
                </Button>
            }
        >
            {say(t, "section.missing")}
        </Notice>
    );
    if (!manifest) return missing;
    switch (part.kind) {
        case "group":
            return nav.groups.some((group) => group.key === part.key) ? (
                <PluginSettings
                    bridge={bridge}
                    manifest={manifest}
                    part={part}
                    appVersion={appVersion}
                />
            ) : (
                missing
            );
        case "profiles":
            if (!nav.profiles || !installed.profiles || !bridge.profile) return missing;
            return (
                <>
                    <ScreenTitle title={say(t, "section.profiles")} />
                    <PluginProfiles bridge={bridge} id={id} profiles={installed.profiles} />
                </>
            );
        case "actions":
            if (!nav.actions) return missing;
            return (
                <>
                    <ScreenTitle title={say(t, "section.actions")} />
                    <PluginActions bridge={bridge} />
                </>
            );
        case "transfer":
            if (!nav.transfer) return missing;
            return (
                <>
                    <ScreenTitle title={say(t, "section.transfer")} />
                    <PluginSettings
                        bridge={bridge}
                        manifest={manifest}
                        part={part}
                        appVersion={appVersion}
                    />
                </>
            );
        case "official":
            if (!nav.official) return missing;
            return (
                <>
                    <ScreenTitle title={say(t, "section.official")} />
                    <OfficialSoftware
                        id={id}
                        bridge={bridge}
                        fallback={
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {say(t, "section.officialNone")}
                            </p>
                        }
                    />
                </>
            );
    }
}

function PluginScreen({
    id,
    mode,
    part = { kind: "general" }
}: {
    id: string;
    mode: "open" | "details";
    part?: PluginScreenPart;
}) {
    const t = useTranslations("account");
    const locale = useLocale();
    const state = usePlugins();
    const toast = useToast();
    const bridge = state.kind === "ready" || state.kind === "loading" ? state.bridge : null;
    const [startUninstall, confirmElement] = useUninstall(bridge);
    const [startInstall, installDialog] = useInstallFlow(
        bridge,
        state.kind === "ready" ? state.snapshot : null
    );
    const hostAction = useHostAction(bridge);
    const [confirmAction, confirmActionElement] = useConfirm();

    const back = <DetailBack href="/account/plugins">{say(t, "page.back")}</DetailBack>;
    if (state.kind === "browser" || state.kind === "old-app") {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                {back}
                <NotHere state={state} />
            </div>
        );
    }
    // A screen of the plugin (actions, profiles...) opens on a one-line title, not
    // on the plugin's icon and name, so its sketch does too: the heading's sketch
    // put a 72px block where nothing lands and the screen jumped up when it
    // arrived (BUG-0333).
    if (state.kind === "loading" && mode === "open" && part.kind !== "general") {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                {back}
                <Skeleton className="h-6 w-40" aria-hidden />
                <Skeleton className="h-40 w-full" aria-hidden />
            </div>
        );
    }
    if (state.kind === "loading") {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                {back}
                <div className="flex min-w-0 gap-4" aria-hidden>
                    <Skeleton className="size-[72px] shrink-0 rounded-md" />
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                        <Skeleton className="h-7 w-48" />
                        <Skeleton className="h-4 w-32" />
                    </div>
                </div>
                <div className="flex gap-2" aria-hidden>
                    <Skeleton className="h-9 w-28" />
                    <Skeleton className="h-9 w-24" />
                </div>
                <Skeleton className="h-40 w-full" />
            </div>
        );
    }
    const listing = pluginListings(state.snapshot).find((item) => item.id === id) ?? null;
    const manifest = listing ? manifestOf(listing) : null;
    if (!listing || !manifest) {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                {back}
                <Notice>{say(t, "detail.notFound")}</Notice>
            </div>
        );
    }
    const { entry, installed } = listing;
    const opened = mode === "open" && Boolean(installed?.manifest);
    // What this plugin declares, for its rail: the rail is drawn from the path, and only this page reads the plugin.
    const nav = pluginNavOf(
        manifest,
        installed?.manifest ? installed : null,
        {
            profiles: Boolean(state.bridge.profile),
            actions: Boolean(state.bridge.actions),
            official: Boolean(state.bridge.official)
        },
        locale
    );
    const seed = <SeedPluginNav id={id} nav={nav} />;
    if (mode === "open" && part.kind !== "general") {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                {seed}
                {back}
                {installed?.manifest ? (
                    <PluginPartScreen
                        id={id}
                        part={part}
                        bridge={state.bridge}
                        installed={installed}
                        nav={nav}
                        appVersion={state.snapshot.appVersion}
                    />
                ) : (
                    <Notice>{say(t, "detail.installFirst")}</Notice>
                )}
            </div>
        );
    }
    const offer = pluginOffer(state.snapshot, id, entry);
    const run = installed ? runLabel(t, installed, entry, locale) : null;
    const size =
        entry && state.snapshot.platform
            ? entry.packages[state.snapshot.platform]?.size
            : undefined;
    const requirements = pluginRequirements(manifest, state.snapshot.platform);
    const releases = entry ? pluginReleases(entry) : [];
    const platforms = platformFamilies(manifest, entry);
    const devices = deviceNames(manifest);
    const actions = installed && state.bridge.runAction ? installed.actions : [];
    const busy = offer.kind === "installing";
    const runHostAction = (action: PluginHostAction) => {
        const vendor = Object.hasOwn(VENDOR_ACTIONS, action.id)
            ? VENDOR_ACTIONS[action.id]
            : undefined;
        if (!vendor) return hostAction.run(id, action.id);
        const app = action.subject ?? say(t, "official.appName");
        void (async () => {
            const ok = await confirmAction({
                title: say(t, vendor.title, { app }),
                description: say(t, vendor.body, { app, device: manifest.name }),
                confirmLabel: say(t, vendor.confirm)
            });
            if (ok)
                hostAction.run(id, action.id, () =>
                    toast.show({ title: say(t, vendor.failed, { app }) })
                );
        })();
    };

    const toggle = (enabled: boolean) => {
        void state.bridge
            .setEnabled(id, enabled)
            .then((done) => {
                if (!done) throw new Error("refused");
            })
            .catch(() => toast.show({ title: say(t, "detail.toggleFailed") }));
    };

    return (
        <div className="flex min-w-0 flex-col gap-6">
            {seed}
            {back}

            <DetailHeader
                mark={<PluginIcon entry={entry} size={72} />}
                name={manifest.name}
                byline={say(t, "card.by", { publisher: manifest.publisher })}
            >
                <p className={cn(settingType.body, "break-words")}>{manifest.summary}</p>
                {run ? (
                    <div className="mt-1">
                        <StatusBadge status={run.status} label={run.label} />
                    </div>
                ) : null}
                {run?.detail ? (
                    <p className={cn(settingType.body, "text-muted-foreground break-words")}>
                        {run.detail}
                    </p>
                ) : null}
            </DetailHeader>

            <section className="flex min-w-0 flex-col gap-3" aria-label={say(t, "detail.actions")}>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {offer.kind !== "installed" ? (
                        <OfferButton
                            offer={offer}
                            href={hrefOf(id)}
                            size="md"
                            onInstall={() => entry && startInstall(entry)}
                        />
                    ) : null}
                    {/* Open stays on the store page while an update waits, as an app's listing keeps it beside Update. */}
                    {!opened && installed?.manifest ? (
                        <Button
                            asChild
                            variant={offer.kind === "installed" ? "primary" : "secondary"}
                        >
                            <Link href={hrefOf(id)}>{say(t, "card.open")}</Link>
                        </Button>
                    ) : null}
                    {opened ? (
                        <Button asChild variant="secondary">
                            <Link href={detailsHrefOf(id)}>{say(t, "card.details")}</Link>
                        </Button>
                    ) : installed?.manifest ? (
                        <Button asChild variant="secondary">
                            <Link href={`${hrefOf(id)}#settings`}>{say(t, "detail.settings")}</Link>
                        </Button>
                    ) : null}
                    {actions.map((action) => (
                        <Button
                            key={action.id}
                            variant="secondary"
                            disabled={hostAction.running !== null || busy}
                            onClick={() => runHostAction(action)}
                        >
                            {hostAction.running === action.id ? (
                                <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
                            ) : null}
                            {hostActionWords(t, action, locale).label}
                        </Button>
                    ))}
                    {installed?.manifest && !opened && nav.transfer ? (
                        <Button asChild variant="ghost">
                            <Link href={pluginHref(id, "transfer")}>
                                <ArrowDownUp className="size-4" />
                                {say(t, "section.transfer")}
                            </Link>
                        </Button>
                    ) : null}
                    {installed && !opened ? (
                        <Button
                            variant="ghost"
                            className="hover:text-danger"
                            disabled={busy}
                            onClick={() => startUninstall(id, manifest.name)}
                        >
                            <Trash2 className="size-4" />
                            {say(t, "detail.uninstall")}
                        </Button>
                    ) : null}
                </div>
                {actions.map((action) => {
                    const detail = hostActionWords(t, action, locale).detail;
                    return detail ? (
                        <p
                            key={action.id}
                            className={cn(settingType.body, "text-muted-foreground break-words")}
                        >
                            {detail}
                        </p>
                    ) : null;
                })}
                {installed ? (
                    <label className="flex min-w-0 items-center justify-between gap-3 sm:justify-start">
                        <span className={cn(settingType.body, "min-w-0")}>
                            {say(t, "detail.enabled")}
                        </span>
                        <Switch
                            checked={installed.enabled}
                            onChange={toggle}
                            disabled={busy}
                            aria-label={say(t, "detail.enabled")}
                        />
                    </label>
                ) : null}
                {/* A device with vendor software to pair with has a screen for it; any other keeps the notice here. */}
                {nav.official ? null : <OfficialSoftware id={id} bridge={state.bridge} />}
                {installed?.update && installed.consent.length > 0 ? (
                    <Notice
                        action={
                            entry ? (
                                <Button size="sm" onClick={() => startInstall(entry)}>
                                    {say(t, "notice.review")}
                                </Button>
                            ) : undefined
                        }
                    >
                        {say(t, "notice.consent", { version: installed.update })}
                    </Notice>
                ) : null}
                {installed?.failed ? (
                    <Notice>{say(t, "notice.failed", { version: installed.failed })}</Notice>
                ) : null}
            </section>

            {opened && installed?.manifest ? (
                <DetailSection id="settings" title={say(t, "detail.settings")}>
                    <AutoUpdateRow bridge={state.bridge} snapshot={state.snapshot} id={id} />
                    {installed.manifest.view ? (
                        <PluginView
                            bridge={state.bridge}
                            manifest={installed.manifest}
                            view={installed.manifest.view}
                        />
                    ) : null}
                    {state.bridge.discord &&
                    installed.manifest.actions?.some((action) => action.group === "discord") ? (
                        <DiscordConnection bridge={state.bridge} />
                    ) : null}
                    {/* Profiles, custom actions and each group of settings are screens of their own, in the plugin's rail. */}
                    <PluginSettings
                        bridge={state.bridge}
                        manifest={installed.manifest}
                        part={{ kind: "general" }}
                        appVersion={state.snapshot.appVersion}
                    />
                </DetailSection>
            ) : null}

            {!opened && entry && entry.screenshots.length > 0 ? (
                <ScreenshotGallery
                    name={manifest.name}
                    shots={entry.screenshots.map(galleryShot)}
                />
            ) : null}

            {!opened && releases.length > 0 ? (
                <DetailSection
                    title={
                        installed?.update
                            ? say(t, "detail.changelogFor", { version: installed.update })
                            : say(t, "detail.changelog")
                    }
                >
                    <DetailReleases
                        releases={releases}
                        current={installed?.version ?? null}
                        words={{
                            version: (version) => say(t, "detail.release", { version }),
                            earlier: say(t, "detail.releaseEarlier"),
                            current: say(t, "detail.releaseCurrent"),
                            showAll: (count) => say(t, "detail.releasesAll", { count }),
                            showLess: say(t, "detail.releasesFewer")
                        }}
                    />
                </DetailSection>
            ) : null}

            {!opened ? (
                <DetailSection title={say(t, "detail.permissions")}>
                    {manifest.permissions.length === 0 && requirements.length === 0 ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {say(t, "install.none")}
                        </p>
                    ) : (
                        <ul
                            className={cn(
                                settingType.body,
                                "text-muted-foreground flex list-disc flex-col gap-1 ps-5"
                            )}
                        >
                            {manifest.permissions.map((permission) => (
                                <li key={permission} className="break-words">
                                    {say(t, `permission.${PERMISSION_KEY[permission]}`)}
                                </li>
                            ))}
                            {requirements.map((requirement) => (
                                <li key={`requires.${requirement.key}`} className="break-words">
                                    {pluginText(requirement.label, locale)}
                                </li>
                            ))}
                        </ul>
                    )}
                </DetailSection>
            ) : null}

            {!opened ? (
                <DetailSection title={say(t, "detail.information")}>
                    <DetailFacts>
                        <Fact label={say(t, "detail.version")}>
                            {installed?.version ?? manifest.version}
                        </Fact>
                        <Fact label={say(t, "detail.size")}>{size ? formatBytes(size) : "-"}</Fact>
                        <Fact label={say(t, "detail.published")}>
                            {entry
                                ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
                                      new Date(entry.published)
                                  )
                                : "-"}
                        </Fact>
                        <Fact label={say(t, "detail.publisher")}>{manifest.publisher}</Fact>
                        <Fact label={say(t, "detail.category")}>
                            {say(t, `category.${manifest.category}`)}
                        </Fact>
                        <Fact label={say(t, "detail.platforms")}>
                            {platforms.length > 0
                                ? platforms.map((family) => say(t, `platform.${family}`)).join(", ")
                                : "-"}
                        </Fact>
                        {devices.length > 0 ? (
                            <Fact label={say(t, "detail.devices")}>{devices.join(", ")}</Fact>
                        ) : null}
                    </DetailFacts>
                </DetailSection>
            ) : null}
            {confirmElement}
            {confirmActionElement}
            {installDialog}
        </div>
    );
}

/** The plugin itself (/account/plugins/<id>), where Open goes; its store page when it is not installed. A `part` is one of its other screens. */
export function PluginPage({ id, part }: { id: string; part?: PluginScreenPart }) {
    return <PluginScreen id={id} mode="open" part={part} />;
}

/** The plugin's store page (/account/plugins/<id>/details), where Details goes. */
export function PluginDetails({ id }: { id: string }) {
    return <PluginScreen id={id} mode="details" />;
}
