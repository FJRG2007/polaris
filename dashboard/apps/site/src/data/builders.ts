/**
 * The public site's data, built from what the repository already has: the app
 * catalogue, the README, the OpenAPI document and the GitHub releases.
 *
 * Pure functions over plain inputs, so the build script feeds them the real
 * sources and the tests feed them fixtures. Nothing here fetches or reads files.
 */
import type { InventoryRoute } from "@/data/api-inventory";
// Relative: the generator bundles this file against the dashboard's own `@/` alias.
import { apiPath } from "./api-pages";
import type { DocPage, DocSection } from "@/data/docs";
import type { SearchRecord } from "@/lib/search-index";
import type { AppDownload } from "@polaris/ui/account-downloads/app-releases";
import type { AndroidStores } from "@polaris/ui/account-downloads/store-listings";
import type { TvGalleryItem } from "@polaris/ui/tv-gallery";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import { PLATFORM_NAMES, TV_MODELS, TV_PRIVACY } from "@polaris/core/tv-compat";

export type SiteLocale = "en" | "es";

export const SITE_LOCALES: readonly SiteLocale[] = ["en", "es"];

/* -------------------------------------------------------------------------- */
/* Marketplace                                                                 */
/* -------------------------------------------------------------------------- */

/** An app's capture, per theme, for a desktop and a phone (as `@polaris/ui/store-card` takes it). */
export interface StoreShot {
    readonly dark: { readonly desktop: string; readonly mobile: string };
    readonly light: { readonly desktop: string; readonly mobile: string };
}

export type StoreSort = "featured" | "name" | "recent";

export const STORE_SORTS: readonly StoreSort[] = ["featured", "name", "recent"];

/** Who is behind an app: Polaris, or another developer whose image Polaris runs. */
export type StoreShelf = "polaris" | "community";

/** One line of an app page's Information list. */
export interface AppFact {
    readonly label: string;
    readonly value: string;
    /** A link the value opens, for the documentation. */
    readonly href?: string;
    /** Drawn as code, for an image reference. */
    readonly code?: boolean;
}

/**
 * One app of the dashboard's Marketplace - a catalogue app or a Deploy
 * template - in one locale, already in the dashboard's own words: the build
 * script reads them with the dashboard's localizer, so the two never differ.
 */
export interface SiteApp {
    readonly id: string;
    readonly name: string;
    readonly category: string;
    readonly categoryLabel: string;
    readonly summary: string;
    readonly description: string;
    readonly keywords: readonly string[];
    readonly comingSoon: boolean;
    /** The app's mark, already rendered to markup by the build script, at 40px and at 72px. */
    readonly mark: string;
    readonly markLarge: string;
    /** The Polaris app logo the entry wears instead of `mark`: `app-logos/<logo>.svg`. */
    readonly logo: string | null;
    /** The placeholder preview's colour and the text colour on it. */
    readonly tint: string;
    readonly ink: string;
    readonly byline: string;
    /** What the card's preview shows, for a screen reader. */
    readonly alt: string;
    /** The card's preview: the app's first capture, as the dashboard's card shows it. */
    readonly shot: StoreShot | null;
    readonly shelf: StoreShelf;
    /** In the dashboard's Featured row. */
    readonly featured: boolean;
    /** The day it joined the catalogue (YYYY-MM-DD), for "Recently added". */
    readonly added: string | null;
    /** The dashboard's capability badges, in words. */
    readonly capabilities: readonly string[];
    /** The terms installing it accepts, when it has any. */
    readonly consent: { readonly label: string; readonly url: string } | null;
    /** "What it needs", line by line, as the dashboard's page lists it. */
    readonly needs: readonly string[];
    readonly facts: readonly AppFact[];
    /** Every capture of it, as its page shows them; none for an app nobody has captured. */
    readonly shots: readonly ShowcaseItem[];
    /** What it replaces, with the logo the site ships for each, as its dashboard page lists it. */
    readonly replaces: readonly { readonly name: string; readonly logo: string }[];
    /** The games it runs, for Game servers. */
    readonly games: readonly {
        readonly id: string;
        readonly name: string;
        readonly summary: string;
        readonly logo: string;
    }[];
}

/** The categories present, in the order they first appear (the dashboard's `storeCategories`). */
export function siteCategories(apps: readonly SiteApp[]): { id: string; label: string }[] {
    const seen = new Map<string, string>();
    for (const app of apps) if (!seen.has(app.category)) seen.set(app.category, app.categoryLabel);
    return [...seen].map(([id, label]) => ({ id, label }));
}

const APP_FIELDS: readonly SearchField<SiteApp>[] = [
    { text: (app) => app.name, weight: 3 },
    { text: (app) => app.summary, weight: 2 },
    { text: (app) => app.keywords, weight: 1 },
    { text: (app) => app.category, weight: 1 }
];

/**
 * The dashboard's `filterStoreApps`: one category or all, the same weighted
 * search, the chosen order, and anything announced but not out yet last.
 */
export function filterSiteApps(
    apps: readonly SiteApp[],
    filter: { query: string; category: string; sort: StoreSort; locale: SiteLocale }
): SiteApp[] {
    const inCategory = filter.category
        ? apps.filter((app) => app.category === filter.category)
        : [...apps];
    const term = filter.query.trim();
    const matched = term ? searchItems(inCategory, term, APP_FIELDS) : inCategory;
    const order = new Map(apps.map((app, index) => [app.id, index]));
    const sorted = [...matched];
    if (filter.sort === "name") {
        const collator = new Intl.Collator(filter.locale, { sensitivity: "base" });
        sorted.sort((left, right) => collator.compare(left.name, right.name));
    } else if (filter.sort === "recent")
        sorted.sort((left, right) => {
            const byDate = (right.added ?? "").localeCompare(left.added ?? "");
            return byDate !== 0 ? byDate : (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0);
        });
    return sorted.sort((left, right) => Number(left.comingSoon) - Number(right.comingSoon));
}

/** The apps split by who is behind them, Polaris's first; an empty shelf is left out. */
export function siteShelves(apps: readonly SiteApp[]): { shelf: StoreShelf; apps: SiteApp[] }[] {
    return (["polaris", "community"] as const)
        .map((shelf) => ({ shelf, apps: apps.filter((app) => app.shelf === shelf) }))
        .filter((group) => group.apps.length > 0);
}

/* -------------------------------------------------------------------------- */
/* Device plugins                                                              */
/* -------------------------------------------------------------------------- */

/** What the marketplace lists: everything, only Polaris apps, or only device plugins. */
export type MarketKind = "all" | "apps" | "plugins";

export const MARKET_KINDS: readonly MarketKind[] = ["all", "apps", "plugins"];

/** A plugin category's id in the shared category bar, kept apart from the apps' own. */
export const PLUGIN_CATEGORY_PREFIX = "plugin:";

/**
 * One device plugin of the published catalog (docs/device-plugins.md), read at
 * build time from the same `clients/device-plugins/<id>/manifest.json` CI signs, in one
 * locale. Its summary and changelog are the publisher's own words.
 */
export interface SitePlugin {
    readonly id: string;
    readonly name: string;
    readonly publisher: string;
    /** "By {publisher}", in the dashboard's words. */
    readonly byline: string;
    readonly summary: string;
    /** `plugin:<category>`, as the category bar names it. */
    readonly category: string;
    readonly categoryLabel: string;
    readonly version: string;
    readonly minAppVersion: string;
    /** The systems it ships for, in words. */
    readonly platforms: readonly string[];
    /** The devices it drives, by name. */
    readonly devices: readonly string[];
    /** What installing it allows, in the dashboard's words. */
    readonly permissions: readonly string[];
    readonly changelog: string;
    /** Its icon under `plugin-icons/`, or null for the package mark. */
    readonly icon: string | null;
    /** A photograph of the hardware under `plugin-icons/`, or null for the placeholder. */
    readonly picture: string | null;
    /** What the photograph shows, in the dashboard's words. */
    readonly pictureAlt: string;
    /** The placeholder's colour and the ink that reads on it. */
    readonly tint: string;
    readonly ink: string;
}

/** The dashboard's own words for plugins in the marketplace. */
export interface PluginWords {
    readonly kinds: Readonly<Record<MarketKind | "label", string>>;
    readonly shelf: string;
    readonly kindApp: string;
    readonly kindPlugin: string;
    /** The search box's placeholder while only plugins are listed. */
    readonly search: string;
    readonly publisher: string;
    readonly permissions: string;
    readonly changelog: string;
    readonly noPermissions: string;
}

const PLUGIN_FIELDS: readonly SearchField<SitePlugin>[] = [
    { text: (plugin) => plugin.name, weight: 3 },
    { text: (plugin) => plugin.summary, weight: 2 },
    { text: (plugin) => [plugin.publisher, ...plugin.devices], weight: 1 },
    { text: (plugin) => plugin.categoryLabel, weight: 1 }
];

/** The plugin categories present, in the order they first appear. */
export function pluginCategories(plugins: readonly SitePlugin[]): { id: string; label: string }[] {
    const seen = new Map<string, string>();
    for (const plugin of plugins)
        if (!seen.has(plugin.category)) seen.set(plugin.category, plugin.categoryLabel);
    return [...seen].map(([id, label]) => ({ id, label }));
}

/** Whether a picked category leaves the apps or the plugins in the list. */
export function kindShows(kind: MarketKind, category: string, of: "apps" | "plugins"): boolean {
    if (kind !== "all" && kind !== of) return false;
    if (!category) return true;
    return category.startsWith(PLUGIN_CATEGORY_PREFIX) === (of === "plugins");
}

/** The plugins a search, category and order leave, as `filterSiteApps` does for apps. */
export function filterSitePlugins(
    plugins: readonly SitePlugin[],
    filter: { query: string; category: string; sort: StoreSort; locale: SiteLocale }
): SitePlugin[] {
    const inCategory = filter.category
        ? plugins.filter((plugin) => plugin.category === filter.category)
        : [...plugins];
    const term = filter.query.trim();
    const matched = term ? searchItems(inCategory, term, PLUGIN_FIELDS) : inCategory;
    if (filter.sort !== "name") return matched;
    const collator = new Intl.Collator(filter.locale, { sensitivity: "base" });
    return [...matched].sort((left, right) => collator.compare(left.name, right.name));
}

/* -------------------------------------------------------------------------- */
/* README                                                                      */
/* -------------------------------------------------------------------------- */

export interface ReplacedTool {
    readonly name: string;
    /** The logo's file name under docs/assets/logos, when the repository has one. */
    readonly logo: string | null;
}

export interface ReplacesRow {
    readonly tools: readonly ReplacedTool[];
    readonly instead: string;
}

/** A tool's name as a logo file name: "Google Drive" is `google-drive`. */
export function logoSlug(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}

/**
 * The "what Polaris replaces" table: the first Markdown table under the heading
 * `heading`. Each left cell is split into tools; a tool gets the logo whose name
 * is its slug, the only one named after it with a suffix ("Fly" is `fly-io.svg`),
 * or the first of its words that is one, or none.
 */
export function parseReplaces(
    markdown: string,
    heading: RegExp,
    logos: ReadonlySet<string>
): ReplacesRow[] {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((line) => /^#{2,3} /.test(line) && heading.test(line));
    if (start < 0) return [];
    const rows: ReplacesRow[] = [];
    let inTable = false;
    for (let index = start + 1; index < lines.length; index++) {
        const line = lines[index] ?? "";
        if (/^#{1,3} /.test(line)) break;
        if (!line.startsWith("|")) {
            if (inTable) break;
            continue;
        }
        inTable = true;
        const cells = line
            .split("|")
            .slice(1, -1)
            .map((cell) => cell.trim());
        // The separator line, and the header row right above it.
        if (
            cells.length < 2 ||
            /^-+$/.test(cells[0] ?? "") ||
            SEPARATOR.test(lines[index + 1] ?? "")
        )
            continue;
        const tools = (cells[0] ?? "")
            .split(/,\s*|\s+and\s+|\s+y\s+/)
            .map((name) => name.trim())
            .filter(Boolean)
            .map((name) => ({ name, logo: logoFor(name, logos) }));
        rows.push({ tools, instead: cells[1] ?? "" });
    }
    return rows;
}

/** A table's `| --- |` line, which comes right after its header row. */
const SEPARATOR = /^\|\s*-{3,}/;

function logoFor(name: string, logos: ReadonlySet<string>): string | null {
    const whole = logoSlug(name);
    if (logos.has(`${whole}.svg`)) return `${whole}.svg`;
    const suffixed = [...logos].filter(
        (file) => file.startsWith(`${whole}-`) && file.endsWith(".svg")
    );
    if (whole && suffixed.length === 1) return suffixed[0] ?? null;
    for (const word of name.split(/\s+/)) {
        const slug = logoSlug(word);
        if (slug && logos.has(`${slug}.svg`)) return `${slug}.svg`;
    }
    return null;
}

export interface ShowcaseItem {
    readonly name: string;
    readonly caption: string;
    /** Media file names under docs/assets/media. */
    readonly dark: string;
    readonly light: string | null;
    /** The phone captures beside them, shown under 640 px; absent when none was taken. */
    readonly darkMobile?: string | null;
    readonly lightMobile?: string | null;
    readonly alt: string;
}

export interface ShowcaseSection {
    readonly heading: string;
    readonly items: readonly ShowcaseItem[];
}

/**
 * The README's screenshots, by section: every `### heading` with the pictures
 * under it, each with its bold name and the caption after it.
 */
export function parseShowcase(markdown: string): ShowcaseSection[] {
    const sections: ShowcaseSection[] = [];
    const parts = markdown.split(/^### /m).slice(1);
    for (const part of parts) {
        const heading = (part.split(/\r?\n/, 1)[0] ?? "").trim();
        const items: ShowcaseItem[] = [];
        for (const cell of part.split(/<td\b/).slice(1)) {
            const dark = /<img src="(?:docs\/)?assets\/media\/([^"]+)"[^>]*alt="([^"]*)"/.exec(cell);
            if (!dark) continue;
            const light = /srcset="(?:docs\/)?assets\/media\/([^"]+)"/.exec(cell);
            const sub = /<sub>[\s\S]*?<b>([^<]+)<\/b>(?:<\/a>)?:?\s*([^<]*)<\/sub>/.exec(cell);
            items.push({
                name: sub?.[1]?.trim() ?? dark[2] ?? "",
                caption: sub?.[2]?.trim() ?? "",
                dark: dark[1] ?? "",
                light: light?.[1] ?? null,
                alt: dark[2] ?? ""
            });
        }
        if (items.length) sections.push({ heading, items });
        // The screenshots end where the README's next top-level section starts.
        if (/^## /m.test(part)) break;
    }
    return sections;
}

/** The install lines the README gives, by shell. */
export function parseInstallLines(markdown: string): {
    unix: string | null;
    windows: string | null;
} {
    // Indented too: the README shows them inside a numbered step.
    return {
        unix: /^[ \t]*(curl -fsSL \S+install\.sh \| sh)$/m.exec(markdown)?.[1] ?? null,
        windows: /^[ \t]*(irm \S+install\.ps1 \| iex)$/m.exec(markdown)?.[1] ?? null
    };
}

/* -------------------------------------------------------------------------- */
/* API reference                                                               */
/* -------------------------------------------------------------------------- */

/** One rule a value has to follow, named by its JSON Schema keyword. */
export interface ApiConstraint {
    readonly kind:
        | "default"
        | "enum"
        | "const"
        | "format"
        | "pattern"
        | "minLength"
        | "maxLength"
        | "minimum"
        | "maximum"
        | "minItems"
        | "maxItems";
    readonly value: string;
}

export interface ApiParameter {
    readonly name: string;
    readonly in: string;
    readonly required: boolean;
    readonly type: string;
    readonly description: string;
    readonly constraints: readonly ApiConstraint[];
}

/** A field of a request body; a nested one is named by its path (`params.cursor`). */
export interface ApiField {
    readonly name: string;
    readonly type: string;
    readonly required: boolean;
    readonly description: string;
    readonly constraints: readonly ApiConstraint[];
}

/** One shape a request body may take: most have one, a body that is one of several has each. */
export interface ApiBodyShape {
    readonly type: string;
    readonly fields: readonly ApiField[];
}

export interface ApiOperation {
    readonly id: string;
    readonly method: string;
    readonly path: string;
    readonly tag: string;
    readonly summary: string;
    readonly description: string;
    readonly parameters: readonly ApiParameter[];
    /** The request body's JSON schema, pretty-printed, when it has one. */
    readonly body: string | null;
    /** The same body as tables of fields, one per shape it may take. */
    readonly bodyShapes: readonly ApiBodyShape[];
    readonly responses: readonly { status: string; description: string }[];
}

type Json = Record<string, unknown>;

const CONSTRAINT_KINDS: readonly ApiConstraint["kind"][] = [
    "default",
    "enum",
    "const",
    "format",
    "pattern",
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "minItems",
    "maxItems"
];

/** A schema with a local `$ref` followed, at most a few hops, so a loop cannot hang the build. */
function resolveSchema(doc: Json, schema: unknown, hops = 0): Json {
    const node = (schema ?? {}) as Json;
    const ref = node.$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/") || hops > 8) return node;
    let target: unknown = doc;
    for (const part of ref.slice(2).split("/")) target = (target as Json | undefined)?.[part];
    return resolveSchema(doc, target, hops + 1);
}

/** How a schema's type reads in a table: `string`, `integer[]`, `string | number`. */
export function schemaType(doc: Json, raw: unknown): string {
    const schema = resolveSchema(doc, raw);
    const union = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined;
    if (Array.isArray(union)) return [...new Set(union.map((one) => schemaType(doc, one)))].join(" | ");
    if (Array.isArray(schema.type)) return schema.type.map(String).join(" | ");
    if (schema.type === "array") return `${schemaType(doc, schema.items)}[]`;
    if (typeof schema.type === "string") return schema.type;
    if ("const" in schema) return typeof schema.const;
    if (Array.isArray(schema.enum)) return typeof schema.enum[0];
    return schema.properties ? "object" : "any";
}

function constraintsOf(schema: Json): ApiConstraint[] {
    const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
    return CONSTRAINT_KINDS.filter((kind) => schema[kind] !== undefined).map((kind) => ({
        kind,
        value:
            kind === "enum" && Array.isArray(schema.enum)
                ? schema.enum.map(show).join(", ")
                : show(schema[kind])
    }));
}

/** The fields of an object schema, nested objects listed under their path, three levels deep. */
function fieldsOf(doc: Json, raw: unknown, prefix = "", depth = 0): ApiField[] {
    const schema = resolveSchema(doc, raw);
    const properties = (schema.properties ?? {}) as Record<string, unknown>;
    const required = new Set((schema.required as string[] | undefined) ?? []);
    return Object.entries(properties).flatMap(([name, value]) => {
        const field = resolveSchema(doc, value);
        const own: ApiField = {
            name: `${prefix}${name}`,
            type: schemaType(doc, field),
            required: required.has(name),
            description: String(field.description ?? ""),
            constraints: constraintsOf(field)
        };
        const nested =
            field.properties && depth < 2 ? fieldsOf(doc, field, `${prefix}${name}.`, depth + 1) : [];
        return [own, ...nested];
    });
}

/** A request body as the shapes it may take, each with its fields. */
export function bodyShapes(doc: Json, raw: unknown): ApiBodyShape[] {
    if (!raw) return [];
    const schema = resolveSchema(doc, raw);
    const union = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined;
    const variants = Array.isArray(union) ? union : [schema];
    return variants.map((variant) => ({
        type: schemaType(doc, variant),
        fields: fieldsOf(doc, variant)
    }));
}

const METHODS = ["get", "post", "put", "patch", "delete"];

/** Every operation of an OpenAPI 3 document, grouped by its first tag in the document's tag order. */
export function apiOperations(doc: Json): { tag: string; operations: ApiOperation[] }[] {
    const paths = (doc.paths ?? {}) as Record<string, Json>;
    const operations: ApiOperation[] = [];
    for (const [path, item] of Object.entries(paths)) {
        for (const method of METHODS) {
            const op = item[method] as Json | undefined;
            if (!op) continue;
            const params = (Array.isArray(op.parameters) ? op.parameters : []) as Json[];
            const body = ((op.requestBody as Json | undefined)?.content as Json | undefined)?.[
                "application/json"
            ] as Json | undefined;
            operations.push({
                id: String(op.operationId ?? `${method}-${path}`),
                method: method.toUpperCase(),
                path,
                tag: String((op.tags as string[] | undefined)?.[0] ?? "Other"),
                summary: String(op.summary ?? ""),
                description: String(op.description ?? ""),
                parameters: params.map((param) => {
                    const schema = resolveSchema(doc, param.schema);
                    return {
                        name: String(param.name ?? ""),
                        in: String(param.in ?? ""),
                        required: param.required === true,
                        type: param.schema ? schemaType(doc, schema) : "string",
                        description: String(param.description ?? schema.description ?? ""),
                        constraints: constraintsOf(schema)
                    };
                }),
                body: body?.schema ? JSON.stringify(body.schema, null, 2) : null,
                bodyShapes: bodyShapes(doc, body?.schema),
                responses: Object.entries((op.responses ?? {}) as Record<string, Json>).map(
                    ([status, value]) => ({
                        status,
                        description: String(value?.description ?? "")
                    })
                )
            });
        }
    }
    const order = ((doc.tags ?? []) as Json[]).map((tag) => String(tag.name));
    const groups = new Map<string, ApiOperation[]>();
    for (const tag of order) groups.set(tag, []);
    for (const op of operations)
        (groups.get(op.tag) ?? groups.set(op.tag, []).get(op.tag)!).push(op);
    return [...groups]
        .filter(([, ops]) => ops.length)
        .map(([tag, ops]) => ({ tag, operations: ops }));
}

/* -------------------------------------------------------------------------- */
/* The whole document                                                          */
/* -------------------------------------------------------------------------- */

/** One app every Polaris comes with, as its row and its own page show it. */
export interface BuiltInSiteApp {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    /** Its switcher category, in words, as its card's badge reads it. */
    readonly categoryLabel: string;
    /** Its icon on its own colour at 40 and 44 px, for a built-in app without a logo file. */
    readonly mark: string;
    readonly markPreview: string;
    /** The placeholder preview's colour and the text colour on it. */
    readonly tint: string;
    readonly ink: string;
    /** What the card's preview shows, for a screen reader. */
    readonly alt: string;
    /** The card's preview: its first capture, as the dashboard's card shows it. */
    readonly shot: StoreShot | null;
    /** The products it replaces; `logo` names a tile in `public/logos`. */
    readonly replaces: readonly { readonly name: string; readonly logo: string }[];
    /** Every capture of it, the README's first; none for an app nobody has captured yet. */
    readonly shots: readonly ShowcaseItem[];
}

/** The dashboard's own words for the built-in row and an app's page. */
export interface BuiltInWords {
    readonly title: string;
    /** The "Built in" badge on its card. */
    readonly badge: string;
    /** Its card's byline, "Part of every Polaris". */
    readonly builtInBy: string;
    readonly open: string;
    readonly replaces: string;
    readonly back: string;
    readonly screenshots: string;
    readonly about: string;
    readonly needsNothing: string;
    /** "By {developer}". */
    readonly by: string;
}

/** The dashboard Marketplace's own words for the list and an app's page. */
export interface StoreWords {
    readonly search: string;
    readonly sortLabel: string;
    readonly sorts: Readonly<Record<StoreSort, string>>;
    readonly categories: string;
    readonly allCategories: string;
    readonly featured: string;
    readonly shelves: Readonly<Record<StoreShelf, string>>;
    readonly noMatch: string;
    readonly details: string;
    readonly install: string;
    /** "More for {name}", the overflow menu's label. */
    readonly more: string;
    readonly comingSoon: string;
    /** "Installing accepts the <link>{label}</link>." */
    readonly consent: string;
    readonly about: string;
    readonly features: string;
    readonly needs: string;
    readonly information: string;
    readonly games: string;
}

export interface LocaleData {
    /** The dashboard's Marketplace, in its order. */
    readonly apps: readonly SiteApp[];
    readonly store: StoreWords;
    /** The apps every Polaris comes with, in the dashboard's order. */
    readonly builtIn: readonly BuiltInSiteApp[];
    readonly builtInWords: BuiltInWords;
    /** The device plugins of the published catalog, in its order. */
    readonly plugins: readonly SitePlugin[];
    readonly pluginWords: PluginWords;
    readonly replaces: readonly ReplacesRow[];
    readonly showcase: readonly ShowcaseSection[];
}

/** A message with `{name}` placeholders filled in. */
export function fill(
    message: string,
    values: Readonly<Record<string, string | number>> = {}
): string {
    return message.replace(/\{(\w+)\}/g, (whole, key: string) =>
        key in values ? String(values[key]) : whole
    );
}

/** The docs pages the TV checker and the privacy switches are drawn on. */
export const TV_COMPAT_SLUG = "polaris-tv-compatibility";
export const TV_PRIVACY_SLUG = "polaris-tv-privacy";

/** What the shared Downloads page is fed with on the site. */
export interface DownloadsData {
    readonly files: Readonly<
        Record<
            "desktop" | "extension" | "streamdeck" | "companion" | "android" | "terminal",
            AppDownload | null
        >
    >;
    /** Where the Android app is listed, as the stores answered at build time. */
    readonly androidStores: AndroidStores;
    readonly storeUrl: string | null;
    /** The TV's themes and add-ons, their screenshots under `tv-gallery/`. */
    readonly tvGallery: readonly TvGalleryItem[];
    /** The dashboard's own catalogs, cut to the Downloads keys, per site locale. */
    readonly messages: Readonly<
        Record<
            SiteLocale,
            {
                account: Record<string, unknown>;
                components: Record<string, unknown>;
                tvCompat: Record<string, unknown>;
            }
        >
    >;
}

export interface SiteData {
    readonly repo: string;
    readonly install: { unix: string | null; windows: string | null };
    readonly locales: Readonly<Record<SiteLocale, LocaleData>>;
    /** The feature guides from `docs/features`, rendered per locale. */
    readonly docs: Readonly<Record<SiteLocale, readonly DocPage[]>>;
    /** The sidebar's groups of those guides, per locale, in reading order. */
    readonly docSections: Readonly<Record<SiteLocale, readonly DocSection[]>>;
    readonly downloadsPage: DownloadsData;
    readonly api: {
        title: string;
        description: string;
        groups: ReturnType<typeof apiOperations>;
        /** Every route that answers to an API key, from the code. */
        routes: InventoryRoute[];
        /** Route handlers left out as the interface's own. */
        internal: number;
        /** Route files read. */
        scanned: number;
    };
}

/**
 * What the docs search looks through in one locale: every guide, each of its
 * sections, and every API operation, listed under the page they belong to.
 */
export function searchRecords(
    data: Pick<SiteData, "docs" | "api"> & Partial<Pick<SiteData, "downloadsPage">>,
    locale: SiteLocale,
    apiTitle: string
): SearchRecord[] {
    const records: SearchRecord[] = [];
    for (const page of data.docs[locale]) {
        const at = `${locale}/docs/${page.slug}/`;
        records.push({ title: page.title, page: page.title, href: at, text: page.text[""] ?? "" });
        for (const heading of page.headings)
            records.push({
                title: heading.text,
                page: page.title,
                href: `${at}#${heading.id}`,
                text: page.text[heading.id] ?? ""
            });
    }
    // Every TV model and brand's privacy switches, so "TCL 55C71K" lands on the checker.
    const compat = data.docs[locale].find((page) => page.slug === TV_COMPAT_SLUG);
    if (compat)
        for (const model of TV_MODELS)
            records.push({
                title: model.model,
                page: compat.title,
                href: `${locale}/docs/${TV_COMPAT_SLUG}/?q=${encodeURIComponent(model.model)}`,
                text: `${model.brand} ${PLATFORM_NAMES[model.platform]} ${model.osVersion ?? ""}`
            });
    const privacy = data.docs[locale].find((page) => page.slug === TV_PRIVACY_SLUG);
    const privacyWords = data.downloadsPage?.messages[locale].tvCompat.privacy as
        { steps?: Record<string, string> } | undefined;
    if (privacy)
        for (const brand of TV_PRIVACY.brands)
            records.push({
                title: brand.brand,
                page: privacy.title,
                href: `${locale}/docs/${TV_PRIVACY_SLUG}/#${brand.id}`,
                text: brand.steps
                    .map((step) => `${step.path} ${privacyWords?.steps?.[step.id] ?? ""}`)
                    .join(" ")
            });
    for (const group of data.api.groups) {
        records.push({
            title: group.tag,
            page: apiTitle,
            href: `${locale}/${apiPath.group(group.tag)}`,
            text: group.operations.map((op) => op.summary || op.path).join(" ")
        });
        for (const op of group.operations)
            records.push({
                title: op.summary || op.path,
                page: apiTitle,
                href: `${locale}/${apiPath.operation({ id: op.id, tag: group.tag })}`,
                text: `${op.method} ${op.path} ${group.tag} ${op.description}`
            });
    }
    return records;
}
