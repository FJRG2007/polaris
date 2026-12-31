/**
 * Which of a repository's tags a service follows, and which of those is newest.
 * Pure, and shared by the settings form and the server.
 *
 * "Newest" is the highest version, not the last one pushed: a fix tagged v1.9.4
 * after v2.0.0 went out must not take v2.0.0 down.
 */

import { z } from "zod";

export interface RepoTag {
    readonly name: string;
    /** The commit it points at. */
    readonly sha: string;
}

/** How many patterns one service may name. */
const MAX_PATTERNS = 10;

/** `v*`, or several with a space between them; `!` leaves some out. */
export const tagPatternSchema = z
    .string()
    .transform((value) => value.trim().split(/[\s,]+/).filter(Boolean).join(" "))
    .refine(
        (value) =>
            value.length > 0 &&
            value.length <= 200 &&
            value.split(" ").length <= MAX_PATTERNS &&
            // What git refuses in a tag's name can never match one.
            value.split(" ").every((part) => /^!?[^!\s~^:?[\\\u0000-\u001f\u007f]+$/.test(part)),
        "Enter the tags to follow, such as v*"
    );

/** `*` stands for anything. Walked rather than turned into a regular expression,
 *  so no pattern can take long. */
function globMatches(pattern: string, name: string): boolean {
    const parts = pattern.split("*");
    if (parts.length === 1) return pattern === name;
    const first = parts[0] ?? "";
    const last = parts[parts.length - 1] ?? "";
    if (name.length < first.length + last.length) return false;
    if (!name.startsWith(first) || !name.endsWith(last)) return false;
    let at = first.length;
    const end = name.length - last.length;
    for (const part of parts.slice(1, -1)) {
        const found = name.indexOf(part, at);
        if (found < 0 || found + part.length > end) return false;
        at = found + part.length;
    }
    return true;
}

/** Whether a tag is one the patterns ask for. */
export function tagMatches(patterns: string, name: string): boolean {
    const all = patterns.split(/\s+/).filter(Boolean);
    const wanted = all.filter((part) => !part.startsWith("!"));
    const unwanted = all.filter((part) => part.startsWith("!"));
    if (unwanted.some((part) => globMatches(part.slice(1), name))) return false;
    // Only exclusions means every other tag.
    return wanted.length === 0 ? all.length > 0 : wanted.some((part) => globMatches(part, name));
}

const pieces = (name: string): string[] =>
    name.replace(/^v(?=\d)/i, "").replace(/\+.*$/, "").match(/\d+|\D+/g) ?? [];

/** Above zero when `a` is the later version. Numbers are compared as numbers, and
 *  v2.0.0-rc.1 comes before v2.0.0. */
export function compareTags(a: string, b: string): number {
    const left = pieces(a);
    const right = pieces(b);
    for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
        const one = left[at];
        const other = right[at];
        if (one === undefined) return /^-[a-z]/i.test(other ?? "") ? 1 : -1;
        if (other === undefined) return /^-[a-z]/i.test(one) ? -1 : 1;
        if (one === other) continue;
        if (/^\d/.test(one) && /^\d/.test(other)) {
            const x = one.replace(/^0+(?=\d)/, "");
            const y = other.replace(/^0+(?=\d)/, "");
            if (x === y) continue;
            return x.length !== y.length ? x.length - y.length : x < y ? -1 : 1;
        }
        // "1.2-rc" against "1.2.1": the part before the dash is the version.
        if (/^-[a-z]/i.test(one) !== /^-[a-z]/i.test(other)) {
            return /^-[a-z]/i.test(one) ? -1 : 1;
        }
        return one < other ? -1 : 1;
    }
    return 0;
}

/** The highest tag the patterns ask for, or null when none is. */
export function newestTag(tags: readonly RepoTag[], patterns: string): RepoTag | null {
    let newest: RepoTag | null = null;
    for (const tag of tags) {
        if (!tagMatches(patterns, tag.name)) continue;
        if (!newest || compareTags(tag.name, newest.name) > 0) newest = tag;
    }
    return newest;
}

/** The tags a service follows, or null when it follows a branch. An environment
 *  made for a branch builds everything in it from that branch. */
export function trackedTags(
    app: { readonly tagPattern: string | null },
    environment: { readonly branch: string | null }
): string | null {
    if (environment.branch?.trim()) return null;
    return app.tagPattern?.trim() || null;
}

/** What is remembered of the last tag seen: its name and commit. "" is "looked,
 *  and none matched", so the first one to appear is new. */
export const tagMark = (tag: RepoTag | null): string => (tag ? `${tag.name} ${tag.sha}` : "");

/** Whether a tag is new next to the remembered one: a later version, or the same
 *  name moved to another commit. Deleting the last one never brings back an older. */
export function isNewTag(tag: RepoTag, mark: string): boolean {
    if (!mark) return true;
    const [name = "", sha = ""] = mark.split(" ");
    if (tag.name === name) return tag.sha !== sha;
    return compareTags(tag.name, name) > 0;
}
