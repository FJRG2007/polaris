/**
 * Dynamic placeholders, the `{...}` a quicklink or a snippet is written with
 * and filled in when it runs - Raycast's syntax (manual/dynamic-placeholders),
 * so a link or a snippet copied from there works here as it is.
 *
 * - `{argument name="term" default="x" options="a, b"}` asks for a value when it
 *   runs; the same name is one value, at most three names. `{query}` is the
 *   older spelling of an argument named "query".
 * - `{clipboard}` and `{clipboard offset=1}` (the history, newest first).
 * - `{date}`, `{time}`, `{datetime}`, `{day}`, with `offset="+2d -3h"` (m, h, d,
 *   M, y), `format="yyyy-MM-dd"` or `locale="fr-FR"`.
 * - `{uuid}`, and `{cursor}` in a snippet: where the caret lands after it.
 * - Modifiers after a bar, chained: `uppercase`, `lowercase`, `trim`,
 *   `percent-encode`, `json-stringify`, `raw`.
 *
 * A link percent-encodes every value unless `raw` says not to, so text typed
 * as an argument can never become part of the address's structure. Braces
 * that are not a placeholder stay as they were written.
 *
 * Pure: the clock, the clipboard and the id come in through the context.
 */

export const PLACEHOLDER_NAMES = [
    "argument",
    "query",
    "clipboard",
    "date",
    "time",
    "datetime",
    "day",
    "uuid",
    "cursor"
] as const;

export type PlaceholderName = (typeof PLACEHOLDER_NAMES)[number];

export const PLACEHOLDER_MODIFIERS = ["uppercase", "lowercase", "trim", "percent-encode", "json-stringify", "raw"] as const;

export type PlaceholderModifier = (typeof PLACEHOLDER_MODIFIERS)[number];

/** Distinct arguments one template may ask for, as Raycast caps them. */
export const MAX_TEMPLATE_ARGUMENTS = 3;

export interface Placeholder {
    readonly kind: "placeholder";
    readonly name: PlaceholderName;
    readonly attributes: Readonly<Record<string, string>>;
    readonly modifiers: readonly PlaceholderModifier[];
}

export type TemplatePart = { readonly kind: "text"; readonly text: string } | Placeholder;

export interface TemplateArgument {
    readonly name: string;
    /** A default makes the argument optional. */
    readonly defaultValue: string | null;
    readonly options: readonly string[];
}

const TOKEN = /\{([a-z-]+)((?:\s+[a-z]+=(?:"[^"]*"|[^\s|}"]+))*)\s*((?:\|\s*[a-z-]+\s*)*)\}/g;
const ATTRIBUTE = /([a-z]+)=(?:"([^"]*)"|([^\s|}"]+))/g;

function isName(value: string): value is PlaceholderName {
    return (PLACEHOLDER_NAMES as readonly string[]).includes(value);
}

function isModifier(value: string): value is PlaceholderModifier {
    return (PLACEHOLDER_MODIFIERS as readonly string[]).includes(value);
}

/** The template as text and placeholders, in order. Anything unknown stays text. */
export function parseTemplate(template: string): TemplatePart[] {
    const parts: TemplatePart[] = [];
    let last = 0;
    for (const match of template.matchAll(TOKEN)) {
        const [whole, name = "", rawAttributes = "", rawModifiers = ""] = match;
        if (!isName(name)) continue;
        const modifiers = rawModifiers
            .split("|")
            .map((modifier) => modifier.trim())
            .filter(Boolean);
        if (!modifiers.every(isModifier)) continue;
        const attributes: Record<string, string> = {};
        for (const attribute of rawAttributes.matchAll(ATTRIBUTE)) attributes[attribute[1]!] = attribute[2] ?? attribute[3] ?? "";
        const at = match.index ?? 0;
        if (at > last) parts.push({ kind: "text", text: template.slice(last, at) });
        parts.push({ kind: "placeholder", name, attributes, modifiers: modifiers as PlaceholderModifier[] });
        last = at + whole.length;
    }
    if (last < template.length) parts.push({ kind: "text", text: template.slice(last) });
    return parts;
}

function argumentName(part: Placeholder): string | null {
    if (part.name === "query") return "query";
    if (part.name !== "argument") return null;
    return part.attributes.name?.trim() || "argument";
}

/** The arguments a template asks for, once per name, in the order they appear. */
export function templateArguments(template: string): TemplateArgument[] {
    const found = new Map<string, TemplateArgument>();
    for (const part of parseTemplate(template)) {
        if (part.kind !== "placeholder") continue;
        const name = argumentName(part);
        if (!name) continue;
        const known = found.get(name);
        const options = (part.attributes.options ?? "")
            .split(",")
            .map((option) => option.trim())
            .filter(Boolean);
        found.set(name, {
            name,
            defaultValue: known?.defaultValue ?? part.attributes.default ?? null,
            options: known && known.options.length > 0 ? known.options : options
        });
    }
    return [...found.values()];
}

export interface FillContext {
    /** Values for the arguments by name; one left out takes its default, or nothing. */
    readonly arguments?: Readonly<Record<string, string>>;
    /** The clipboard, newest first; on the web only what was just read. */
    readonly clipboard?: readonly string[];
    readonly now: Date;
    /** The reader's locale, for dates without a `locale` of their own. */
    readonly locale?: string;
    readonly uuid?: () => string;
}

export interface Filled {
    readonly text: string;
    /** Where `{cursor}` was, counted in UTF-16 units of `text`; null without one. */
    readonly cursor: number | null;
}

const OFFSET = /([+-])(\d{1,4})([mhdMy])/g;

/** "+2d -3h": the time moved by each step, in the order written. */
export function applyOffset(now: Date, offset: string): Date {
    const moved = new Date(now.getTime());
    for (const [, sign, amount, unit] of offset.matchAll(OFFSET)) {
        const by = Number(amount) * (sign === "-" ? -1 : 1);
        if (unit === "m") moved.setMinutes(moved.getMinutes() + by);
        else if (unit === "h") moved.setHours(moved.getHours() + by);
        else if (unit === "d") moved.setDate(moved.getDate() + by);
        else if (unit === "M") moved.setMonth(moved.getMonth() + by);
        else if (unit === "y") moved.setFullYear(moved.getFullYear() + by);
    }
    return moved;
}

const pad = (value: number, size = 2) => String(value).padStart(size, "0");

/**
 * Unicode date patterns, the common subset: yyyy yy MMMM MMM MM M dd d EEEE EEE
 * HH H hh h mm ss a, and 'quoted text'.
 */
export function formatDatePattern(date: Date, pattern: string, locale = "en-US"): string {
    const name = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(date);
    return pattern.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|ss|a/g, (token, quoted?: string) => {
        if (quoted !== undefined) return quoted;
        const hours = date.getHours();
        switch (token) {
            case "yyyy":
                return pad(date.getFullYear(), 4);
            case "yy":
                return pad(date.getFullYear() % 100);
            case "MMMM":
                return name({ month: "long" });
            case "MMM":
                return name({ month: "short" });
            case "MM":
                return pad(date.getMonth() + 1);
            case "M":
                return String(date.getMonth() + 1);
            case "dd":
                return pad(date.getDate());
            case "d":
                return String(date.getDate());
            case "EEEE":
                return name({ weekday: "long" });
            case "EEE":
                return name({ weekday: "short" });
            case "HH":
                return pad(hours);
            case "H":
                return String(hours);
            case "hh":
                return pad(hours % 12 || 12);
            case "h":
                return String(hours % 12 || 12);
            case "mm":
                return pad(date.getMinutes());
            case "ss":
                return pad(date.getSeconds());
            default:
                return hours < 12 ? "AM" : "PM";
        }
    });
}

function dateValue(part: Placeholder, context: FillContext): string {
    const at = part.attributes.offset ? applyOffset(context.now, part.attributes.offset) : context.now;
    const locale = part.attributes.locale || context.locale || "en-US";
    if (part.attributes.format) return formatDatePattern(at, part.attributes.format, locale);
    const format = (options: Intl.DateTimeFormatOptions) => {
        try {
            return new Intl.DateTimeFormat(locale, options).format(at);
        } catch {
            return new Intl.DateTimeFormat("en-US", options).format(at);
        }
    };
    if (part.name === "date") return format({ dateStyle: "medium" });
    if (part.name === "time") return format({ timeStyle: "short" });
    if (part.name === "day") return format({ weekday: "long" });
    return format({ dateStyle: "medium", timeStyle: "short" });
}

function rawValue(part: Placeholder, context: FillContext): string {
    const name = argumentName(part);
    if (name) return context.arguments?.[name] ?? part.attributes.default ?? "";
    switch (part.name) {
        case "clipboard":
            return context.clipboard?.[Math.max(0, Number.parseInt(part.attributes.offset ?? "0", 10) || 0)] ?? "";
        case "uuid":
            return context.uuid?.() ?? "";
        case "cursor":
            return "";
        default:
            return dateValue(part, context);
    }
}

function modified(value: string, modifiers: readonly PlaceholderModifier[]): string {
    let out = value;
    for (const modifier of modifiers) {
        if (modifier === "uppercase") out = out.toUpperCase();
        else if (modifier === "lowercase") out = out.toLowerCase();
        else if (modifier === "trim") out = out.trim();
        else if (modifier === "percent-encode") out = encodeURIComponent(out);
        else if (modifier === "json-stringify") out = JSON.stringify(out).slice(1, -1);
    }
    return out;
}

/**
 * The template with every placeholder replaced. `link` percent-encodes each
 * value unless it says `raw` or already says `percent-encode`.
 */
export function fillTemplate(template: string, context: FillContext, mode: "link" | "text"): Filled {
    let text = "";
    let cursor: number | null = null;
    for (const part of parseTemplate(template)) {
        if (part.kind === "text") {
            text += part.text;
            continue;
        }
        if (part.name === "cursor") {
            cursor ??= text.length;
            continue;
        }
        const value = modified(rawValue(part, context), part.modifiers);
        const encode = mode === "link" && !part.modifiers.includes("raw") && !part.modifiers.includes("percent-encode");
        text += encode ? encodeURIComponent(value) : value;
    }
    return { text, cursor };
}

/** Whether the template reads the clipboard, so a caller asks for it only then. */
export function templateReadsClipboard(template: string): boolean {
    return parseTemplate(template).some((part) => part.kind === "placeholder" && part.name === "clipboard");
}
