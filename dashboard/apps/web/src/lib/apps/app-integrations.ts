/**
 * How an installed app plugs into the surfaces core draws for every app: the
 * word on a notice's "Open ..." button, what the id in one of its screens'
 * addresses is (Polar's screen context), which of its links become a chip when
 * pasted, the words that narrow search to its records, and the launcher
 * commands it answers through a parser core already has ("timer 10m"), and
 * the kinds of notification it sends with the section they are listed under.
 *
 * An app declares them in its package.json under `polaris.integrations`; the
 * bundler copies that block into the bundle's manifest, so an app built into the
 * image and one delivered later say it the same way, with no dashboard update.
 * The server reads them from the loaded bundles (`lib/app-bundles/integrations`)
 * and hands the browser the same views (`RuntimeAppsRegistrar`). Core never
 * names an app here: an app that is not installed has no entry and leaves no
 * trace on any of these surfaces.
 *
 * Client-safe: plain data, no server import.
 */

import { z } from "zod";
import * as core from "@polaris/core";

const localized = (max: number) =>
    z.object({ "en-US": z.string().trim().min(1).max(max) }).catchall(z.string().trim().min(1).max(max));

/** A route as the file tree spells it: `/calendar/e/[id]`, `/places/[[...path]]`. */
const ROUTE = z
    .string()
    .max(200)
    .regex(/^\/[a-z0-9][a-z0-9-]*(\/(?:[a-z0-9][a-z0-9-]*|\[[a-zA-Z]\w{0,39}\]|\[\[\.\.\.[a-zA-Z]\w{0,39}\]\]))*$/);

/** One of the app's own API routes. */
const API_ROUTE = z.string().max(200).regex(/^\/api(\/[a-z0-9][a-z0-9-]*){1,8}$/);

/** The reference kinds an app's page may stand for; the others are core's own screens. */
export const APP_REFERENCE_KINDS = ["event"] as const;
export type AppReferenceKind = (typeof APP_REFERENCE_KINDS)[number];

/** The launcher parsers core has. `clock`: "alarm 7:30", "timer 10m", "stopwatch". */
export const LAUNCHER_PARSERS = ["clock"] as const;
export type LauncherParser = (typeof LAUNCHER_PARSERS)[number];

/** One of the app's pages, with at most one fixed query value: `/calendar/time?tab=alarms`. */
const PAGE = z.string().max(200).regex(/^\/[a-z0-9][a-z0-9/-]*(\?[a-z][a-zA-Z0-9]*=[a-z0-9-]+)?$/);

/** A notification group's id, and the first part of a kind's (`calendar.reminder`). */
const NOTIFICATION_GROUP = z.string().regex(/^[a-z][a-z0-9-]{1,47}$/);

/** One kind of notification it sends, as Account > Notifications lists it. */
const notificationKindSchema = z.object({
    /** `<namespace>.<kind>`: its id, or the top segment of one of its routes (`places.sighting`).
     *  Stored in every account's rules and mutes, so it never changes. */
    id: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-zA-Z0-9.-]{0,63}$/),
    /** The group it is listed and muted under: one of its own, or a core group named
     *  like one of its routes. Its first `notificationGroups` entry when absent. */
    group: NOTIFICATION_GROUP.optional(),
    label: localized(160),
    description: localized(300),
    level: z.enum(["info", "success", "warning", "danger"]),
    /** The page it opens, one of its own. */
    target: ROUTE,
    defaults: z.object({ inapp: z.boolean(), email: z.boolean() }).optional(),
    unreadWhenViewing: z.boolean().optional()
});

/** `polaris.integrations` in an app's package.json, as its bundle manifest carries it. */
export const appIntegrationsSchema = z.object({
    /** The "Open ..." button of a notice whose link lands on one of these, most specific first. */
    opens: z
        .array(z.object({ route: ROUTE, label: localized(40) }))
        .max(32)
        .default([]),
    /**
     * Each of its signed-in screens whose address carries a value: the kind of
     * record the value is and the segment that holds it, or a null kind for a
     * view or a tab. Most specific first.
     */
    screenKinds: z
        .array(
            z.object({
                route: ROUTE,
                kind: z.string().trim().min(1).max(60).nullable(),
                id: z.string().regex(/^\w{1,40}$/).optional()
            })
        )
        .max(64)
        .default([]),
    /** Its pages that stand for a reference kind, so a pasted link to one becomes a chip. */
    references: z
        .array(z.object({
                    kind: z.enum(APP_REFERENCE_KINDS),
                    // One `[id]`, the uuid the chip stands for; no catch-all.
                    route: ROUTE.refine((route) => route.split("[id]").length === 2 && !route.includes("[[..."))
                }))
        .max(8)
        .default([]),
    /** Extra words that narrow search to records, for an app that answers record search. */
    recordWords: z
        .array(z.string().regex(/^[a-z][a-z0-9-]{1,23}$/))
        .max(4)
        .default([]),
    /** Launcher commands read by a core parser, answered by one of its API routes. */
    launcherParsers: z
        .array(
            z.object({
                parser: z.enum(LAUNCHER_PARSERS),
                /** Where the command is posted (`{ command, zone }`). */
                post: API_ROUTE,
                /** The page each kind of command opens once it ran. */
                opens: z.object({ alarm: PAGE, timer: PAGE, stopwatch: PAGE })
            })
        )
        .max(4)
        .default([]),
    /** The sections of its own it lists its notifications under, after the group each names. */
    notificationGroups: z
        .array(z.object({ id: NOTIFICATION_GROUP, label: localized(40), after: NOTIFICATION_GROUP.optional() }))
        .max(4)
        .default([]),
    /** The kinds of notification it sends. */
    notificationKinds: z.array(notificationKindSchema).max(32).default([])
});

export type AppIntegrations = z.infer<typeof appIntegrationsSchema>;

/** One app's integrations in one language: what the server hands the browser. */
export interface AppIntegrationsView {
    readonly app: string;
    readonly opens: readonly { readonly route: string; readonly label: string }[];
    readonly screenKinds: readonly { readonly route: string; readonly kind: string | null; readonly id?: string }[];
    readonly references: readonly { readonly kind: AppReferenceKind; readonly route: string }[];
    /** Whether search's records command asks it (its extension answers `searchRecords`, and a
     *  catalog-delivered app's manifest says so in `provides`). Worked out by the server. */
    readonly searchesRecords: boolean;
    readonly recordWords: readonly string[];
    readonly launcherParsers: readonly AppIntegrations["launcherParsers"][number][];
    /** The top segments of its own routes: what its notification kinds' ids and groups may start with.
     *  These three are absent from a view that carries no notifications. */
    readonly namespaces?: readonly string[];
    /** Its notification groups and kinds, in every language it wrote (core picks the reader's). */
    readonly notificationGroups?: readonly AppIntegrations["notificationGroups"][number][];
    readonly notificationKinds?: readonly (AppIntegrations["notificationKinds"][number] & { readonly group: string })[];
}

/** A localized text in the reader's language, else its language's nearest, else English. */
function textIn(words: Readonly<Record<string, string>>, locale: string): string {
    const language = locale.split("-")[0];
    const near = Object.keys(words).find((key) => key.split("-")[0] === language);
    return words[locale] ?? (near ? words[near] : undefined) ?? (words["en-US"] as string);
}

/** Whether `route` is at or under one of `prefixes`. */
function under(route: string, prefixes: ReadonlySet<string>): boolean {
    for (const prefix of prefixes) if (route === prefix || route.startsWith(`${prefix}/`)) return true;
    return false;
}

/** The static part of a route before its first dynamic segment: `/calendar/booking/[id]` is `/calendar/booking`. */
export function staticPrefix(route: string): string {
    const index = route.search(/\/\[/);
    return index === -1 ? route : route.slice(0, index);
}

/**
 * An app's declared block as views in `locale`, or null when it is malformed.
 * Every route must be one of its own: under the static part of a route its
 * bundle serves (`prefixes`, see `staticPrefix`) or under `/x/<id>`. One that is
 * not is left out, so an app cannot relabel or claim another's screens.
 */
export function integrationsView(
    app: string,
    raw: unknown,
    prefixes: ReadonlySet<string>,
    locale: string,
    searchesRecords = false
): AppIntegrationsView | null {
    const parsed = appIntegrationsSchema.safeParse(raw ?? {});
    if (!parsed.success) return null;
    const own = (route: string) => under(route, prefixes) || route === `/x/${app}` || route.startsWith(`/x/${app}/`);
    const block = parsed.data;
    // `/x/<id>` and the API are every app's; the shared `/apps` area is core's.
    const namespaces = [...new Set([...prefixes].map((prefix) => prefix.split("/")[1] ?? ""))].filter(
        (segment) => segment && !["x", "api", "apps"].includes(segment)
    );
    const fallbackGroup = block.notificationGroups[0]?.id;
    return {
        app,
        opens: block.opens.filter((entry) => own(entry.route)).map((entry) => ({ route: entry.route, label: textIn(entry.label, locale) })),
        screenKinds: block.screenKinds
            .filter((entry) => own(entry.route))
            .filter((entry) => entry.kind === null || (entry.id !== undefined && entry.route.includes(`[${entry.id}]`))),
        references: block.references.filter((entry) => own(entry.route)),
        searchesRecords,
        recordWords: searchesRecords ? block.recordWords : [],
        launcherParsers: block.launcherParsers.filter(
            (entry) => own(entry.post) && Object.values(entry.opens).every((page) => own(page.split("?")[0]!))
        ),
        namespaces,
        notificationGroups: block.notificationGroups,
        notificationKinds: block.notificationKinds.flatMap((kind) => {
            const group = kind.group ?? fallbackGroup;
            return group && own(kind.target) ? [{ ...kind, group }] : [];
        })
    };
}

type State = { views: readonly AppIntegrationsView[]; key: string };

const state = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-integrations")] ??= {
    views: [],
    key: "[]"
}) as State;

/** Replace every app's integrations with `views`; the same list again does nothing. */
export function registerAppIntegrations(views: readonly AppIntegrationsView[]): void {
    const key = JSON.stringify(views);
    if (key === state.key) return;
    state.key = key;
    state.views = views;
    registerNotificationKinds(views);
}

const INTEGRATIONS_SOURCE = "integrations";

/**
 * The apps' notification kinds into core's catalog, under the groups and names
 * they gave them, as a registration of their own: the published catalog's
 * (`runtime-apps`) retains only its own, so neither wipes the other.
 */
function registerNotificationKinds(views: readonly AppIntegrationsView[]): void {
    core.retainAppNotificationKinds(views.map((view) => view.app), INTEGRATIONS_SOURCE);
    for (const view of views) {
        const namespaces = new Set(view.namespaces ?? []);
        core.registerAppNotificationKinds(
            view.app,
            view.app,
            (view.notificationKinds ?? []).map((kind) => ({
                id: kind.id,
                group: kind.group,
                label: kind.label["en-US"],
                description: kind.description["en-US"],
                words: Object.fromEntries(
                    Object.entries(kind.label).flatMap(([locale, label]) => {
                        const description = kind.description[locale];
                        return description ? [[locale, { label, description }]] : [];
                    })
                ),
                level: kind.level,
                target: kind.target,
                ...(kind.defaults ? { defaults: kind.defaults } : {}),
                ...(kind.unreadWhenViewing ? { unreadWhenViewing: true } : {})
            })),
            {
                source: INTEGRATIONS_SOURCE,
                own: {
                    namespaces: [...namespaces],
                    // Its routes were already held to the ones its bundle serves (`integrationsView`).
                    ownsTarget: (target) => namespaces.has(target.split("/")[1] ?? "") || target.startsWith(`/x/${view.app}/`),
                    groups: (view.notificationGroups ?? []).map((group) => ({
                        id: group.id,
                        label: group.label["en-US"],
                        words: group.label,
                        ...(group.after ? { after: group.after } : {})
                    }))
                }
            }
        );
    }
}

/** Every app's integrations registered now. */
export function appIntegrations(): readonly AppIntegrationsView[] {
    return state.views;
}

/** A route as a pattern over addresses, with the names of the segments it captures. */
export function compileRoute(route: string, open: "exact" | "prefix"): { pattern: RegExp; names: string[] } {
    const names: string[] = [];
    let source = "";
    for (const segment of route.split("/").filter(Boolean)) {
        const rest = /^\[\[\.\.\.(\w+)\]\]$/.exec(segment);
        const one = /^\[(\w+)\]$/.exec(segment);
        if (rest) {
            names.push(rest[1]!);
            source += open === "exact" ? "(?:/(.*))?" : "(?:/[^?#]*)?";
        } else if (one) {
            names.push(one[1]!);
            source += "/([^/?#]+)";
        } else {
            source += `/${segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
        }
    }
    return { pattern: new RegExp(open === "exact" ? `^${source || "/"}/?$` : `^${source}(?:[/?#]|$)`), names };
}

/** The label an installed app gives a notice link, or null when none claims it. */
export function appNoticeOpens(href: string): string | null {
    for (const view of state.views) {
        for (const entry of view.opens) if (compileRoute(entry.route, "prefix").pattern.test(href)) return entry.label;
    }
    return null;
}

/** The apps search's records command asks. */
export function recordSearchApps(): readonly string[] {
    return state.views.filter((view) => view.searchesRecords).map((view) => view.app);
}

/** The words the apps that answer record search add to its command ("crm"). */
export function recordWords(): readonly string[] {
    return [...new Set(state.views.flatMap((view) => view.recordWords))];
}

/** The launcher commands of one parser the installed apps answer, with their app. */
export function launcherParsersOf(parser: LauncherParser): readonly (AppIntegrationsView["launcherParsers"][number] & { app: string })[] {
    return state.views.flatMap((view) => view.launcherParsers.filter((entry) => entry.parser === parser).map((entry) => ({ ...entry, app: view.app })));
}
