/** Whether an event starts a workflow: the `on:` filters. */

export interface TriggerEvent {
    readonly name: "push" | "pull_request" | "workflow_dispatch";
    /** For a push, the ref pushed. For a pull request, its base branch. */
    readonly ref: string;
    /** The activity of a pull request, such as `opened`. */
    readonly action?: string;
    /** Files changed, or null when not all of them are known. */
    readonly files: readonly string[] | null;
}

export class TriggerError extends Error {}

const PULL_REQUEST_DEFAULT = ["opened", "synchronize", "reopened"];

/** One filter pattern as a regular expression: `*`, `**`, `?`, `+`, `[]`. */
export function patternToRegExp(pattern: string): RegExp {
    let out = "";
    for (let at = 0; at < pattern.length; at++) {
        const char = pattern[at]!;
        if (char === "\\" && at + 1 < pattern.length) {
            out += pattern[++at]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        } else if (char === "*") {
            if (pattern[at + 1] === "*") {
                at++;
                // `**/` also matches no folder at all.
                if (pattern[at + 1] === "/") {
                    at++;
                    out += "(?:.*/)?";
                } else out += ".*";
            } else out += "[^/]*";
        } else if (char === "?" || char === "+") {
            if (!out) throw new TriggerError(`Pattern cannot start with ${char}`);
            out += char;
        } else if (char === "[") {
            const end = pattern.indexOf("]", at);
            const set = end < 0 ? "" : pattern.slice(at + 1, end);
            if (!/^[A-Za-z0-9_.-]+$/.test(set)) throw new TriggerError("Unsupported character set in a pattern");
            out += `[${set}]`;
            at = end;
        } else out += char.replace(/[.^${}()|\]\\]/g, "\\$&");
    }
    try {
        return new RegExp(`^${out}$`);
    } catch {
        throw new TriggerError("Unreadable pattern");
    }
}

/** The patterns in order: the last one that matches decides. */
export function included(patterns: readonly string[], value: string): boolean {
    let result = false;
    for (const pattern of patterns) {
        const negated = pattern.startsWith("!");
        if (patternToRegExp(negated ? pattern.slice(1) : pattern).test(value)) result = !negated;
    }
    return result;
}

const list = (value: unknown): string[] | null => {
    if (value === undefined || value === null) return null;
    const items = Array.isArray(value) ? value : [value];
    if (!items.every((item) => typeof item === "string")) throw new TriggerError("A filter must be text");
    return items as string[];
};

const FILTERS = new Set(["branches", "branches-ignore", "tags", "tags-ignore", "paths", "paths-ignore", "types"]);

/** `on` as parsed from the file. */
export function triggers(on: unknown, event: TriggerEvent): boolean {
    if (typeof on === "string") return on === event.name && defaultsAllow(event);
    if (Array.isArray(on)) return on.includes(event.name) && defaultsAllow(event);
    if (!on || typeof on !== "object" || !Object.hasOwn(on, event.name)) return false;
    const config = (on as Record<string, unknown>)[event.name];
    if (event.name === "workflow_dispatch") return true;
    if (config === null || config === undefined) return defaultsAllow(event);
    if (typeof config !== "object") throw new TriggerError("Unreadable trigger");
    const filters = config as Record<string, unknown>;
    const unknown = Object.keys(filters).find((key) => !FILTERS.has(key));
    if (unknown) throw new TriggerError(`Unsupported filter: ${unknown}`);
    for (const key of ["branches", "tags", "paths"]) {
        if (key in filters && `${key}-ignore` in filters) throw new TriggerError(`${key} and ${key}-ignore together`);
    }

    if (event.name === "pull_request") {
        const types = list(filters.types) ?? PULL_REQUEST_DEFAULT;
        if (!event.action || !types.includes(event.action)) return false;
    }

    const isTag = event.name === "push" && event.ref.startsWith("refs/tags/");
    const short = event.ref.replace(/^refs\/(heads|tags)\//, "");
    const kind = isTag ? "tags" : "branches";
    const other = isTag ? "branches" : "tags";
    const only = list(filters[kind]);
    const ignore = list(filters[`${kind}-ignore`]);
    // A filter for the other kind of ref alone leaves this kind out.
    if (!only && !ignore && (filters[other] !== undefined || filters[`${other}-ignore`] !== undefined)) return false;
    if (only && !included(only, short)) return false;
    if (ignore && included(ignore, short)) return false;

    // Paths are not weighed for tags, and an unknown list of files runs.
    if (isTag || event.files === null) return true;
    const paths = list(filters.paths);
    const skipped = list(filters["paths-ignore"]);
    if (paths && !event.files.some((file) => included(paths, file))) return false;
    return !(skipped && event.files.every((file) => included(skipped, file)));
}

function defaultsAllow(event: TriggerEvent): boolean {
    return event.name !== "pull_request" || PULL_REQUEST_DEFAULT.includes(event.action ?? "");
}
