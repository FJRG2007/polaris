/**
 * The checks a review passes before it is posted: a suggestion only offers to
 * be committed when it fits the lines it names, a finding already open is not
 * said again, and a finding must quote code that is really there.
 *
 * Pure. Reading the reviewed files is the caller's, passed in as `Reader`.
 */

/** The reviewed file's lines, or null when it cannot be read. */
export type Reader = (path: string) => string[] | null;

export interface Anchored {
    path: string;
    line: number;
    startLine?: number | undefined;
    side?: "LEFT" | "RIGHT" | undefined;
}

/** How far from its anchor the code a finding quotes may sit. */
export const EVIDENCE_REACH = 30;

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();
/** A line that says something: braces and blank lines repeat everywhere. */
const telling = (line: string): boolean => /[A-Za-z0-9_]{2,}/.test(line);
const indented = (line: string): boolean => /^\s/.test(line);

/** A suggestion without the one trailing line break that would add a blank line. */
export function trimSuggestion(suggestion: string): string {
    return suggestion.replace(/\r\n/g, "\n").replace(/\n$/, "");
}

/**
 * Whether committing `suggestion` over the range would do what it looks like:
 * replace exactly those lines. False for a removed line, a range outside the
 * file, a change that changes nothing, one that repeats the line beside the
 * range (the sign its range is off), or one that lost its indentation.
 */
export function suggestionApplies(
    finding: Anchored & { suggestion: string },
    read: Reader
): boolean {
    if (finding.side === "LEFT") return false;
    const file = read(finding.path);
    if (!file) return false;
    const start = finding.startLine ?? finding.line;
    if (start < 1 || finding.line < start || finding.line > file.length) return false;
    const current = file.slice(start - 1, finding.line);
    const text = trimSuggestion(finding.suggestion);
    // Deleting the lines.
    if (text === "") return true;
    const next = text.split("\n");
    if (next.join("\n").trimEnd() === current.join("\n").trimEnd()) return false;

    const repeats = (mine: string, beside: string | undefined, replaced: string): boolean =>
        next.length > 1 &&
        beside !== undefined &&
        telling(beside) &&
        squash(mine) === squash(beside) &&
        squash(mine) !== squash(replaced);
    if (repeats(next[0]!, file[start - 2], current[0]!)) return false;
    if (repeats(next[next.length - 1]!, file[finding.line], current[current.length - 1]!))
        return false;

    const written = current.filter((line) => line.trim() !== "");
    if (
        written.length > 0 &&
        written.every(indented) &&
        !next.some((line) => line.trim() !== "" && indented(line))
    )
        return false;
    return true;
}

/**
 * Whether the code a finding quotes is in the reviewed file near the line it is
 * about. A removed line is not in the reviewed file, and a file that cannot be
 * read proves nothing either way: both pass.
 */
export function evidenceHolds(
    finding: Anchored & { evidence?: string | undefined },
    read: Reader
): boolean {
    const quoted = squash(finding.evidence ?? "");
    if (!quoted) return false;
    if (finding.side === "LEFT") return true;
    const file = read(finding.path);
    if (!file) return true;
    const from = Math.max(0, (finding.startLine ?? finding.line) - 1 - EVIDENCE_REACH);
    const near = squash(file.slice(from, finding.line + EVIDENCE_REACH).join("\n"));
    return near.includes(quoted);
}

/** What two findings share when they are the same one: the file, and the title,
 *  or the explanation where there is no title. A line moves; these do not. */
export function findingKey(path: string, title: string | undefined, body: string): string {
    const said = squash(title ?? "") || squash(body).slice(0, 200);
    return `${path}\n${said.toLowerCase()}`;
}

const MARK = /<!-- polaris:finding=[0-9a-f]{8} -->/;

/** FNV-1a: a name for a finding, not a secret. */
function hash(text: string): string {
    let value = 0x811c9dc5;
    for (const char of text) value = Math.imul(value ^ char.codePointAt(0)!, 0x01000193) >>> 0;
    return value.toString(16).padStart(8, "0");
}

/** Written under an inline comment, so a later review knows what was said. */
export function findingMark(key: string): string {
    return `<!-- polaris:finding=${hash(key)} -->`;
}

/** The mark of a comment already on the pull request, or null for one without. */
export function markOf(body: string): string | null {
    return MARK.exec(body)?.[0] ?? null;
}
