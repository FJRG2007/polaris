/**
 * What betrays an optional app inside core: its id, the route prefixes its
 * bundle serves, the permission keys its manifest checks and the i18n
 * namespaces its own catalogs define. Every list is read from the app packages
 * under dashboard/apps/, never written by hand, so an app added there is
 * guarded the day it lands (docs/building-apps.md#core-never-names-an-app).
 */

import { pathToFileURL } from "node:url";
import { join, relative, sep } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

export const DASHBOARD = join(__dirname, "..", "..", "..", "..");

export interface AppToken {
    /** `id:<id>`, `route:<prefix>`, `perm:<key>` or `ns:<namespace>`: how the allowlist names it. */
    readonly token: string;
    readonly app: string;
    readonly pattern: RegExp;
}

interface Manifest {
    readonly polaris?: {
        readonly id?: string;
        readonly catalog?: {
            readonly permissions?: readonly string[];
            readonly permissionDefs?: readonly { key: string }[];
        };
    };
}

/** Segments that are shared roots of the host, never one app's: a prefix goes one segment past them. */
const SHARED_ROOTS = new Set(["api", "apps", "servers", "installed"]);

const quote = "[\"'`]";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, (char) => `\\${char}`);

/** The static prefixes an app's bundle serves (pages and route handlers under src/routes), outermost first. */
export function routePrefixes(dir: string): string[] {
    const root = join(dir, "src", "routes");
    if (!existsSync(root)) return [];
    const found = new Set<string>();
    const walk = (at: string) => {
        for (const name of readdirSync(at)) {
            const path = join(at, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (name === "page.tsx" || name === "route.ts") {
                const segments = relative(root, at).split(sep).filter(Boolean);
                const kept: string[] = [];
                for (const segment of segments) {
                    if (segment.startsWith("[") || segment.startsWith("(")) break;
                    kept.push(segment);
                    if (!SHARED_ROOTS.has(segment)) break;
                }
                if (kept.length > 0 && !SHARED_ROOTS.has(kept[kept.length - 1]!))
                    found.add(`/${kept.join("/")}`);
            }
        }
    };
    walk(root);
    return [...found].sort();
}

/** The namespaces an app's own catalogs define (`messages/en-US/index.ts`). */
async function namespaces(dir: string): Promise<string[]> {
    const index = join(dir, "messages", "en-US", "index.ts");
    if (!existsSync(index)) return [];
    const catalog = (await import(pathToFileURL(index).href)) as {
        default: Record<string, unknown>;
    };
    return Object.keys(catalog.default);
}

/** Every token of every app package, read from the packages themselves. */
export async function appTokens(): Promise<AppToken[]> {
    const apps = join(DASHBOARD, "apps");
    const tokens = new Map<string, AppToken>();
    const add = (token: string, app: string, pattern: RegExp) =>
        tokens.set(token, { token, app, pattern });
    // A namespace two apps share (`mcpTools`) is still neither app's to core.
    for (const name of readdirSync(apps).sort()) {
        const file = join(apps, name, "package.json");
        if (!existsSync(file)) continue;
        const polaris = (readAppPackage(file) as Manifest).polaris;
        const id = polaris?.id;
        if (!id || !polaris?.catalog) continue;
        const dir = join(apps, name);
        add(`id:${id}`, id, new RegExp(`${quote}${escape(id)}${quote}`, "g"));
        for (const prefix of routePrefixes(dir))
            add(`route:${prefix}`, id, new RegExp(`${quote}${escape(prefix)}(?=["'\`/?#])`, "g"));
        const permissions = [
            ...(polaris.catalog.permissions ?? []),
            ...(polaris.catalog.permissionDefs ?? []).map((definition) => definition.key)
        ];
        for (const key of new Set(permissions))
            add(`perm:${key}`, id, new RegExp(`${quote}${escape(key)}${quote}`, "g"));
        for (const namespace of await namespaces(dir)) {
            add(
                `ns:${namespace}`,
                id,
                new RegExp(
                    `(?:useTranslations|getTranslations)\\(\\s*${quote}${escape(namespace)}${quote}`,
                    "g"
                )
            );
        }
    }
    return [...tokens.values()];
}

/** The code of a file without its comments, so prose that explains a mechanism is not counted. */
export function code(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/**
 * The core this guard holds: the dashboard's own source and every shared
 * package except the host contract (`packages/app-host`), which is the generic
 * plumbing apps are built against and names none of them.
 */
export function coreFiles(): string[] {
    const roots = [join(DASHBOARD, "apps", "web", "src")];
    for (const name of readdirSync(join(DASHBOARD, "packages")).sort()) {
        if (name === "app-host") continue;
        const src = join(DASHBOARD, "packages", name, "src");
        if (existsSync(src)) roots.push(src);
    }
    const files: string[] = [];
    const walk = (at: string) => {
        for (const name of readdirSync(at)) {
            if (name === "node_modules") continue;
            const path = join(at, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !name.includes(".generated."))
                files.push(path);
        }
    };
    for (const root of roots) walk(root);
    return files.sort();
}

/** Every token core still names, by file (relative to dashboard/, POSIX) and token, with its count. */
export async function coreMentions(): Promise<Record<string, Record<string, number>>> {
    const tokens = await appTokens();
    const found: Record<string, Record<string, number>> = {};
    for (const file of coreFiles()) {
        const text = code(readFileSync(file, "utf8"));
        const where = relative(DASHBOARD, file).split(sep).join("/");
        for (const { token, pattern } of tokens) {
            const count = (text.match(pattern) ?? []).length;
            if (count > 0) (found[where] ??= {})[token] = count;
        }
    }
    return found;
}

/** Core's own message files that carry an app's namespace. */
export async function coreNamespaceFiles(): Promise<string[]> {
    const tokens = (await appTokens()).filter((one) => one.token.startsWith("ns:"));
    const messages = join(DASHBOARD, "apps", "web", "messages", "en-US");
    return tokens
        .map((one) => one.token.slice(3))
        .filter((namespace) => existsSync(join(messages, `${namespace}.json`)));
}
