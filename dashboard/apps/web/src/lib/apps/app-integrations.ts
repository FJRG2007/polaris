/**
 * How an installed app plugs into the surfaces core draws for every app: the
 * word on a notice's "Open ..." button, what the id in one of its screens'
 * addresses is (Polar's screen context), which of its links become a chip when
 * pasted, the words that narrow search to its records, and the launcher
 * commands it answers through a parser core already has ("timer 10m").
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

    /* ---------------------------------------------------------------------- */
    /* Shortcuts, badges and automations (refactor/apps-automations-shortcuts-badges) */
    /* ---------------------------------------------------------------------- */

    /**
     * Its keyboard shortcuts, listed in Settings and its `?` sheet under its own
     * list (`places`), each id `<list>.<action>`. Ids are what an account's moved
     * keys are stored by, so a list keeps its name for good.
     */
    shortcuts: z
        .object({
            list: z.string().regex(/^[a-z][a-zA-Z0-9]{1,23}$/),
            label: localized(40),
            groups: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/), localized(60)),
            actions: z
                .array(
                    z.object({
                        id: z.string().regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*){1,4}$/),
                        group: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/),
                        scope: z.string().regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*){0,3}$/),
                        defaults: z.array(z.string().min(1).max(40)).max(4),
                        fixed: z.array(z.string().min(1).max(40)).max(4).optional(),
                        label: localized(80)
                    })
                )
                .max(64)
        })
        .optional(),
    /**
     * Its progress badges: each one a ladder of thresholds over a number its
     * extension counts (`AppExtension.badgeValues`), drawn with its own glyph (one
     * SVG path on a 24 by 24 grid). The id is what earned levels are stored by
     * (`ladder:<id>`), so a badge keeps its id for good.
     */
    badges: z
        .array(
            z.object({
                id: z.string().regex(/^[a-z][a-zA-Z0-9]{1,31}$/),
                unit: z.enum(core.BADGE_UNITS),
                thresholds: z
                    .array(z.number().int().positive())
                    .min(1)
                    .max(10)
                    .refine((steps) => steps.every((step, at) => at === 0 || step > steps[at - 1]!)),
                name: localized(40),
                description: localized(160),
                glyph: z.string().max(400).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/)
            })
        )
        .max(4)
        .default([])
});

export type AppIntegrations = z.infer<typeof appIntegrationsSchema>;

/** Words in every language the manifest has, English always among them. */
export type LocalizedWords = Readonly<Record<string, string>>;

/** One app's shortcut list, its words kept in every language so each reader picks theirs. */
export interface AppShortcutsView {
    readonly list: string;
    readonly label: LocalizedWords;
    readonly groups: Readonly<Record<string, LocalizedWords>>;
    readonly actions: readonly {
        readonly id: string;
        readonly group: string;
        readonly scope: string;
        readonly defaults: readonly string[];
        readonly fixed?: readonly string[];
        readonly label: LocalizedWords;
    }[];
}

/** One app's progress badge, its words in every language. */
export interface AppBadgeView {
    readonly id: string;
    readonly unit: core.BadgeUnit;
    readonly thresholds: readonly number[];
    readonly name: LocalizedWords;
    readonly description: LocalizedWords;
    readonly glyph: string;
}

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
    /** Its keyboard shortcuts; only ids under its own list. */
    readonly shortcuts?: AppShortcutsView;
    /** Its progress badges. */
    readonly badges?: readonly AppBadgeView[];
}

/** A localized text in the reader's language, else its language's nearest, else English. */
export function textIn(words: Readonly<Record<string, string>>, locale: string): string {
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
        ...(block.shortcuts
            ? {
                  shortcuts: {
                      ...block.shortcuts,
                      actions: block.shortcuts.actions.filter((action) => action.id.startsWith(`${block.shortcuts!.list}.`))
                  }
              }
            : {}),
        ...(block.badges.length ? { badges: block.badges } : {})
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
    core.registerAppShortcuts(
        views.flatMap((view) =>
            view.shortcuts
                ? [{ app: view.app, list: view.shortcuts.list, definitions: view.shortcuts.actions.map(({ label: _label, ...action }) => action) }]
                : []
        )
    );
    core.registerAppBadgeLadders(
        views.flatMap((view) => (view.badges ?? []).map((badge) => ({ app: view.app, id: badge.id, unit: badge.unit, thresholds: badge.thresholds })))
    );
}

/** The words an installed app gave one of its shortcut lists, groups or actions; null for core's own. */
export function appShortcutWords(): {
    list: (list: string) => LocalizedWords | null;
    group: (list: string, group: string) => LocalizedWords | null;
    action: (id: string) => LocalizedWords | null;
} {
    const lists = new Map(state.views.flatMap((view) => (view.shortcuts ? [[view.shortcuts.list, view.shortcuts] as const] : [])));
    return {
        list: (list) => lists.get(list)?.label ?? null,
        group: (list, group) => lists.get(list)?.groups[group] ?? null,
        action: (id) => lists.get(id.split(".")[0]!)?.actions.find((action) => action.id === id)?.label ?? null
    };
}

/** The installed app's progress badge by its id, words and glyph included; null for core's own. */
export function appBadge(id: string): (AppBadgeView & { app: string }) | null {
    for (const view of state.views) {
        const badge = view.badges?.find((entry) => entry.id === id);
        if (badge) return { ...badge, app: view.app };
    }
    return null;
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
