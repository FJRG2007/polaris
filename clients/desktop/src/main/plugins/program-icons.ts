/**
 * The icon of each program a device plugin lists (a knob's programs, named by
 * their executable's stem: `Spotify`), read from the running executable the
 * way Explorer shows it. Asked by the plugin's page for the names it draws,
 * never pushed with the live values: those come several times a second and a
 * picture is a few kilobytes.
 */

import type { Seen } from "../game-detect";

/** The most names one ask may carry: a plugin lists at most 64 programs. */
export const PROGRAM_ICON_NAMES_MAX = 64;
/** The longest name a plugin reports. */
const NAME_MAX = 80;

/** One program's name as compared: no case, no `.exe`. */
export function iconKey(name: string): string {
    return name.trim().toLowerCase().replace(/\.exe$/, "");
}

/** The names asked for, checked: strings, trimmed, bounded, each once. */
export function readIconNames(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const names = new Map<string, string>();
    for (const item of value) {
        if (typeof item !== "string") continue;
        const name = item.trim();
        if (name.length === 0 || name.length > NAME_MAX || names.has(iconKey(name))) continue;
        names.set(iconKey(name), name);
        if (names.size === PROGRAM_ICON_NAMES_MAX) break;
    }
    return [...names.values()];
}

/** Where each wanted program runs from, by its compared name; a process listed without a path is skipped. */
export function iconPaths(keys: ReadonlySet<string>, seen: readonly Seen[]): Map<string, string> {
    const paths = new Map<string, string>();
    for (const item of seen) {
        if (typeof item === "string" || !item.path) continue;
        const file = item.path.trim().split(/[\\/]/).at(-1) ?? "";
        const key = iconKey(file);
        if (keys.has(key) && !paths.has(key)) paths.set(key, item.path);
    }
    return paths;
}

/**
 * Icons by program, kept for the app's lifetime: a program's icon does not
 * change while it runs, and one whose picture could not be read is not read
 * again. A program not running now has no path to read from, so it is looked
 * for again on a later ask.
 */
export class ProgramIcons {
    private readonly kept = new Map<string, string | null>();

    constructor(
        private readonly list: () => Promise<readonly Seen[]>,
        private readonly picture: (path: string) => Promise<string | null>
    ) {}

    async of(names: readonly string[]): Promise<Record<string, string>> {
        const wanted = new Map(names.map((name) => [iconKey(name), name] as const));
        const missing = new Set([...wanted.keys()].filter((key) => !this.kept.has(key)));
        if (missing.size > 0) {
            const seen = await this.list().catch((): readonly Seen[] => []);
            const paths = iconPaths(missing, seen);
            await Promise.all(
                [...paths].map(async ([key, path]) => {
                    this.kept.set(key, await this.picture(path).catch(() => null));
                })
            );
        }
        const icons: Record<string, string> = {};
        for (const [key, name] of wanted) {
            const icon = this.kept.get(key);
            if (icon) icons[name] = icon;
        }
        return icons;
    }
}
