/**
 * Quicklinks: a named link the launcher opens, with placeholders filled in
 * when it runs (`placeholders.ts`) - "gh polaris" opening a GitHub search, a
 * ticket by number, a dashboard for today's date. Raycast's model
 * (manual/quicklinks): a name, a link, an icon, the browser it opens in, an
 * alias; kept by the account or shared with an organization.
 *
 * A link is a web or mail address and nothing else. Its scheme is written in
 * the template itself, before any placeholder, so what somebody types as an
 * argument can never turn it into another kind of address.
 */

import { z } from "zod";
import { launcherAliasSchema } from "./launcher-items.js";
import { fillTemplate, MAX_TEMPLATE_ARGUMENTS, templateArguments, type FillContext } from "../placeholders.js";

export const QUICKLINK_NAME_MAX = 100;
export const QUICKLINK_LINK_MAX = 2000;
/** Quicklinks one account keeps of its own; an organization keeps as many. */
export const MAX_QUICKLINKS = 300;
/** Entries one import file may carry. */
export const QUICKLINK_IMPORT_MAX = 500;

/** The icons a quicklink can wear instead of its site's own. */
export const QUICKLINK_ICONS = [
    "link",
    "search",
    "globe",
    "book",
    "code",
    "mail",
    "calendar",
    "map",
    "music",
    "video",
    "cart",
    "file",
    "star",
    "bug"
] as const;

export type QuicklinkIcon = (typeof QUICKLINK_ICONS)[number];

/**
 * Where a quicklink opens. `default` is the browser the computer opens links
 * with; the others are browsers the desktop app can start by name when they are
 * installed. The web opens every link in a new tab whatever this says.
 */
export const QUICKLINK_BROWSERS = ["default", "chrome", "edge", "firefox", "brave", "opera", "vivaldi", "safari"] as const;

export type QuicklinkBrowser = (typeof QUICKLINK_BROWSERS)[number];

const SCHEMES = /^(https?:\/\/[^\s/{}?#]+|mailto:)/i;

/** Whether a filled-in link may be opened: a web or mail address, nothing else. */
export function isOpenableLink(url: string): boolean {
    if (!/^(https?:|mailto:)/i.test(url)) return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
    } catch {
        return false;
    }
}

export const quicklinkLinkSchema = z
    .string()
    .trim()
    .min(1)
    .max(QUICKLINK_LINK_MAX)
    .refine((link) => SCHEMES.test(link), { message: "Start with https://, http:// or mailto:" })
    .refine((link) => templateArguments(link).length <= MAX_TEMPLATE_ARGUMENTS, {
        message: `At most ${MAX_TEMPLATE_ARGUMENTS} arguments`
    });

export const quicklinkInputSchema = z.object({
    name: z.string().trim().min(1).max(QUICKLINK_NAME_MAX),
    link: quicklinkLinkSchema,
    icon: z.enum(QUICKLINK_ICONS).nullable().default(null),
    openWith: z.enum(QUICKLINK_BROWSERS).default("default"),
    alias: launcherAliasSchema.nullable().default(null),
    /** Shared with this organization instead of kept by the account. */
    orgId: z.string().uuid().nullable().default(null)
});

export type QuicklinkInput = z.input<typeof quicklinkInputSchema>;
export type QuicklinkData = z.output<typeof quicklinkInputSchema>;

export const quicklinkSaveSchema = quicklinkInputSchema.extend({ id: z.string().uuid().nullable().default(null) });

export interface Quicklink {
    readonly id: string;
    readonly name: string;
    readonly link: string;
    readonly icon: QuicklinkIcon | null;
    readonly openWith: QuicklinkBrowser;
    readonly alias: string | null;
    /** The organization it is shared with, or null for the account's own. */
    readonly orgId: string | null;
    readonly orgName: string | null;
    /** Whether this reader may change or delete it. */
    readonly editable: boolean;
}

/**
 * One entry of an import or export file: Raycast's format (`name`, `link`,
 * `iconName`, `openWith`) plus an alias. Fields Raycast writes that mean
 * nothing here are ignored; an icon or browser not known here falls back.
 */
export const quicklinkFileEntrySchema = z
    .object({
        name: z.string(),
        link: z.string(),
        iconName: z.string().optional(),
        openWith: z.string().optional(),
        alias: z.string().optional()
    })
    .passthrough();

export const quicklinkFileSchema = z.array(z.unknown()).max(QUICKLINK_IMPORT_MAX);

export interface QuicklinkFileEntry {
    readonly name: string;
    readonly link: string;
    readonly iconName?: string;
    readonly openWith?: string;
    readonly alias?: string;
}

function knownIcon(name: string | undefined): QuicklinkIcon | null {
    const plain = name?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
    return (QUICKLINK_ICONS as readonly string[]).includes(plain) ? (plain as QuicklinkIcon) : null;
}

function knownBrowser(name: string | undefined): QuicklinkBrowser {
    const plain = name?.toLowerCase() ?? "";
    return QUICKLINK_BROWSERS.find((browser) => browser !== "default" && plain.includes(browser)) ?? "default";
}

export interface ReadQuicklinkFile {
    readonly entries: QuicklinkData[];
    /** Entries that are not a quicklink this can open (no name, not a web or mail address). */
    readonly rejected: number;
}

/** An import file's entries, each read on its own: a bad one is counted, never the whole file refused. */
export function readQuicklinkFile(raw: unknown): ReadQuicklinkFile | null {
    const list = quicklinkFileSchema.safeParse(raw);
    if (!list.success) return null;
    const entries: QuicklinkData[] = [];
    let rejected = 0;
    for (const item of list.data) {
        const entry = quicklinkFileEntrySchema.safeParse(item);
        const parsed = entry.success
            ? quicklinkInputSchema.safeParse({
                  name: entry.data.name,
                  link: entry.data.link,
                  icon: knownIcon(entry.data.iconName),
                  openWith: knownBrowser(entry.data.openWith),
                  alias: entry.data.alias || null
              })
            : null;
        if (parsed?.success) entries.push(parsed.data);
        else if (entry.success && parsed && !parsed.success) {
            // An alias that cannot be one is dropped; the quicklink still comes in.
            const bare = quicklinkInputSchema.safeParse({
                name: entry.data.name,
                link: entry.data.link,
                icon: knownIcon(entry.data.iconName),
                openWith: knownBrowser(entry.data.openWith)
            });
            if (bare.success) entries.push(bare.data);
            else rejected += 1;
        } else rejected += 1;
    }
    return { entries, rejected };
}

/** The export file: what `readQuicklinkFile` reads back, and what Raycast imports. */
export function quicklinkFile(quicklinks: readonly Pick<Quicklink, "name" | "link" | "icon" | "openWith" | "alias">[]): QuicklinkFileEntry[] {
    return quicklinks.map((quicklink) => ({
        name: quicklink.name,
        link: quicklink.link,
        ...(quicklink.icon ? { iconName: quicklink.icon } : {}),
        ...(quicklink.openWith !== "default" ? { openWith: quicklink.openWith } : {}),
        ...(quicklink.alias ? { alias: quicklink.alias } : {})
    }));
}

/** Same name and same link: what an import skips as already there. */
export function quicklinkKey(quicklink: Pick<Quicklink, "name" | "link">): string {
    return `${quicklink.name.trim().toLowerCase()}\n${quicklink.link.trim()}`;
}

/** The link to open for these values, or null when what comes out is not a web or mail address. */
export function quicklinkUrl(link: string, context: FillContext): string | null {
    const url = fillTemplate(link, context, "link").text.trim();
    return isOpenableLink(url) ? url : null;
}

/** The host a quicklink's site icon is asked of, read from the part before any placeholder. */
export function quicklinkHost(link: string): string | null {
    const match = /^https?:\/\/([^\s/{}?#:]+)/i.exec(link.trim());
    return match ? match[1]!.toLowerCase() : null;
}

export interface QuicklinkMatch {
    readonly quicklink: Quicklink;
    /** What was typed after the name or alias: the first argument's value. */
    readonly rest: string;
    /** An alias typed whole, which ranks above any name. */
    readonly byAlias: boolean;
}

/**
 * The quicklinks a term names, best first: an alias typed whole (with or
 * without text after it), then names that start with what is typed, then names
 * that contain it. "gh polaris" finds the alias "gh" with "polaris" for its
 * first argument; "github" finds "GitHub search" with nothing yet.
 */
export function matchQuicklinks(quicklinks: readonly Quicklink[], term: string, limit = 6): QuicklinkMatch[] {
    const typed = term.trim();
    if (!typed) return [];
    const lower = typed.toLowerCase();
    const space = typed.search(/\s/);
    const head = (space < 0 ? typed : typed.slice(0, space)).toLowerCase();
    const tail = space < 0 ? "" : typed.slice(space + 1).trim();
    const aliased: QuicklinkMatch[] = [];
    const starts: QuicklinkMatch[] = [];
    const contains: QuicklinkMatch[] = [];
    for (const quicklink of quicklinks) {
        if (quicklink.alias && quicklink.alias === head) {
            aliased.push({ quicklink, rest: tail, byAlias: true });
            continue;
        }
        const name = quicklink.name.toLowerCase();
        // "github polaris" against "GitHub": the name, then the argument.
        if (tail && name === head) starts.push({ quicklink, rest: tail, byAlias: false });
        else if (name.startsWith(lower)) starts.push({ quicklink, rest: "", byAlias: false });
        else if (name.includes(lower)) contains.push({ quicklink, rest: "", byAlias: false });
    }
    return [...aliased, ...starts, ...contains].slice(0, limit);
}
