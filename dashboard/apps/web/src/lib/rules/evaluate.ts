/**
 * Whether a pull request breaks a rule. Pure: it is handed the changed files
 * and answers, with no network, no database and no model.
 *
 * Fail-closed throughout. A rule that cannot be evaluated - a diff GitHub did
 * not send, a manifest that does not parse, a pattern that runs too long - is a
 * violation, never a pass.
 *
 * Server-only (`node:vm`, to stop a runaway pattern).
 */

import { runInNewContext } from "node:vm";
import { globToRegExp } from "@/lib/polar/native/glob";
import { branchMatches, type Rule } from "@polaris/core";

export interface ChangedFile {
    readonly path: string;
    /** The name it had before, when it was renamed. */
    readonly previousPath?: string | null;
    readonly status: string;
    readonly additions: number;
    readonly deletions: number;
    /** The unified diff. Absent for binaries and diffs too large to send. */
    readonly patch?: string | null;
}

/** A manifest's text before and after. Null before is a new file; null after
 *  is one that could not be read. */
export interface Manifest {
    readonly before: string | null;
    readonly after: string | null;
}

export interface Change {
    readonly files: readonly ChangedFile[];
    /** By path, for every changed manifest `needsContent` names. */
    readonly manifests: ReadonlyMap<string, Manifest>;
}

export interface Violation {
    readonly rule: Rule;
    /** Where, as `path` or `path:line`. Never the matched text, which may be
     *  the very secret a rule exists to keep out. */
    readonly where: string[];
    /** Set when the rule could not be evaluated. */
    readonly unreadable?: boolean;
}

/** How long one rule's pattern gets over the whole change. */
const PATTERN_TIMEOUT_MS = 2_000;
/** And every pattern of one change together: the matching holds the thread, so
 *  a long list of slow ones must not hold it for minutes. */
const PATTERNS_BUDGET_MS = 5_000;
const WHERE_MOST = 20;

/** Extensions that are never text somebody runs, so a missing diff is expected. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|pdf|zip|gz|tgz|7z|rar|woff2?|ttf|otf|eot|mp[34]|webm|mov|wav|ogg)$/i;

/** A glob with no slash is a file name at any depth, as in .gitignore. */
function matcher(glob: string): (path: string) => boolean {
    const clean = glob.replace(/^\/+/, "");
    const regex = globToRegExp(clean.includes("/") ? clean : `**/${clean}`);
    return (path) => regex.test(path);
}

export function within(globs: readonly string[]): (path: string) => boolean {
    const tests = globs.map(matcher);
    return (path) => tests.some((test) => test(path));
}

/** Both names of a file: moving it out of a protected place is changing it. */
function namesOf(file: ChangedFile): string[] {
    return file.previousPath ? [file.path, file.previousPath] : [file.path];
}

/** The lines a patch adds, with their line numbers in the new file. */
export function addedLines(patch: string): Array<{ line: number; text: string }> {
    const added: Array<{ line: number; text: string }> = [];
    let line = 0;
    for (const row of patch.split("\n")) {
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row);
        if (hunk) line = Number(hunk[1]);
        else if (row.startsWith("+")) added.push({ line: line++, text: row.slice(1).replace(/\r$/, "") });
        else if (!row.startsWith("-") && !row.startsWith("\\")) line++;
    }
    return added;
}

/** The added lines of the files in scope, and the ones whose diff is not whole. */
function diffOf(files: readonly ChangedFile[], scope: (path: string) => boolean) {
    const lines: Array<{ path: string; line: number; text: string }> = [];
    const unread: string[] = [];
    for (const file of files) {
        if (file.status === "removed" || !scope(file.path)) continue;
        // Moved and not edited: nothing was added.
        if (file.status === "renamed" && file.additions === 0 && file.deletions === 0) continue;
        if (!file.patch) {
            if (!BINARY.test(file.path)) unread.push(file.path);
            continue;
        }
        const added = addedLines(file.patch);
        // GitHub cuts long diffs; a cut one hides lines.
        if (added.length < file.additions) unread.push(file.path);
        for (const one of added) lines.push({ path: file.path, ...one });
    }
    return { lines, unread };
}

/** Indexes of the lines a pattern matches. Throws when it runs too long. */
export function matching(pattern: string, texts: string[], until: number): number[] {
    const left = Math.min(PATTERN_TIMEOUT_MS, until - Date.now());
    if (left <= 0) throw new Error("the patterns ran out of time");
    return runInNewContext(
        "const regex = new RegExp(pattern); const found = []; for (let i = 0; i < texts.length; i++) if (regex.test(texts[i])) found.push(i); found",
        { pattern, texts },
        { timeout: left }
    ) as number[];
}

// --- Dependencies ---------------------------------------------------------------

/** Manifests read in full and compared, name by name. */
const PARSED = /(^|\/)(package\.json|composer\.json|go\.mod|requirements[^/]*\.txt)$/i;
/** Manifests with no parser here: an added line naming the dependency counts. */
const SCANNED = /(^|\/)(Cargo\.toml|pyproject\.toml|Pipfile|Gemfile|pubspec\.yaml|pom\.xml|build\.gradle(\.kts)?)$/i;
const JSON_SECTIONS = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
    "require",
    "require-dev"
];

/** The changed files a dependency rule needs the full text of. */
export function needsContent(file: ChangedFile): boolean {
    return file.status !== "removed" && PARSED.test(file.path);
}

/** pip reads `Foo_Bar`, `foo.bar` and `foo-bar` as one package. */
const python = (name: string): string => name.toLowerCase().replace(/[_.]+/g, "-");

/** Every dependency a manifest declares, lowercased. Throws on one that does
 *  not parse. */
export function dependencyNames(path: string, text: string): Set<string> {
    const names = new Set<string>();
    if (/\.json$/i.test(path)) {
        const json = JSON.parse(text) as Record<string, unknown>;
        for (const section of JSON_SECTIONS) {
            for (const [name, spec] of Object.entries((json[section] ?? {}) as Record<string, unknown>)) {
                names.add(name.toLowerCase());
                // "alias": "npm:real-name@1" installs real-name.
                const alias = typeof spec === "string" ? /^npm:(@?[^@]+)/.exec(spec) : null;
                if (alias) names.add(alias[1]!.toLowerCase());
            }
        }
    } else if (/go\.mod$/i.test(path)) {
        for (const row of text.split("\n")) {
            const found = /^\s*(?:require\s+)?([\w.-]+\.[a-z]{2,}\/\S+)\s+v\S+/i.exec(row);
            if (found) names.add(found[1]!.toLowerCase());
        }
    } else {
        for (const row of text.split("\n")) {
            const found = /^\s*([A-Za-z0-9][\w.-]*)/.exec(row);
            if (found) names.add(python(found[1]!));
            const egg = /#egg=([\w.-]+)/.exec(row);
            if (egg) names.add(python(egg[1]!));
        }
    }
    return names;
}

function dependencyViolation(rule: Extract<Rule, { kind: "dependency" }>, change: Change): Violation | null {
    const where: string[] = [];
    const unread: string[] = [];
    for (const file of change.files) {
        if (file.status === "removed") continue;
        if (PARSED.test(file.path)) {
            const manifest = change.manifests.get(file.path);
            if (!manifest || manifest.after === null) {
                unread.push(file.path);
                continue;
            }
            try {
                const before =
                    manifest.before === null ? new Set<string>() : dependencyNames(file.path, manifest.before);
                const isPython = /\.txt$/i.test(file.path);
                const banned = rule.names.map((name) => (isPython ? python(name) : name.toLowerCase()));
                for (const name of dependencyNames(file.path, manifest.after))
                    if (!before.has(name) && banned.some((glob) => branchMatches(glob, name)))
                        where.push(`${file.path} (${name})`);
            } catch {
                unread.push(file.path);
            }
        } else if (SCANNED.test(file.path)) {
            const diff = diffOf([file], () => true);
            unread.push(...diff.unread);
            for (const one of diff.lines) {
                const words = one.text.toLowerCase().split(/[^\w@./-]+/);
                if (rule.names.some((name) => words.some((word) => branchMatches(name.toLowerCase(), word))))
                    where.push(`${one.path}:${one.line}`);
            }
        }
    }
    if (where.length) return { rule, where };
    return unread.length ? { rule, where: unread, unreadable: true } : null;
}

// --- Rules ----------------------------------------------------------------------

function check(rule: Rule, change: Change, until: number): Violation | null {
    const { files } = change;
    switch (rule.kind) {
        case "path": {
            const inside = within(rule.paths);
            if (rule.action === "block") {
                const hit = files.filter((file) => namesOf(file).some(inside));
                return hit.length ? { rule, where: hit.map((file) => file.path) } : null;
            }
            // A file that was deleted or moved away is not the change asked for.
            const kept = files.some((file) => file.status !== "removed" && inside(file.path));
            return kept ? null : { rule, where: [] };
        }
        case "pattern": {
            const inside = rule.paths.length ? within(rule.paths) : () => true;
            const diff = diffOf(files, inside);
            const found = matching(
                rule.pattern,
                diff.lines.map((one) => one.text),
            until
            );
            if (rule.action === "require") {
                // Nothing added in scope leaves nothing to require it of.
                if (found.length || (diff.lines.length === 0 && diff.unread.length === 0)) return null;
                return { rule, where: diff.unread, ...(diff.unread.length ? { unreadable: true } : {}) };
            }
            if (found.length)
                return { rule, where: found.map((index) => `${diff.lines[index]!.path}:${diff.lines[index]!.line}`) };
            return diff.unread.length ? { rule, where: diff.unread, unreadable: true } : null;
        }
        case "together": {
            const first = within(rule.paths);
            const second = within(rule.others);
            const triggers = files.filter((file) => namesOf(file).some(first));
            if (triggers.length === 0) return null;
            if (rule.action === "require") {
                const came = files.some((file) => file.status !== "removed" && second(file.path));
                return came ? null : { rule, where: triggers.map((file) => file.path) };
            }
            const came = files.filter((file) => namesOf(file).some(second));
            return came.length ? { rule, where: came.map((file) => file.path) } : null;
        }
        case "size": {
            const inside = rule.paths.length ? within(rule.paths) : () => true;
            const total = files
                .filter((file) => namesOf(file).some(inside))
                .reduce((sum, file) => sum + file.additions + file.deletions, 0);
            return total > rule.maxLines ? { rule, where: [`${total} > ${rule.maxLines}`] } : null;
        }
        case "dependency":
            return dependencyViolation(rule, change);
        // Held in the session (`session.ts`); a pull request shows neither.
        case "command":
        case "tool":
            return null;
    }
}

/** Every rule the change breaks, in the rules' own order. */
export function evaluateRules(rules: readonly Rule[], change: Change): Violation[] {
    const violations: Violation[] = [];
    const until = Date.now() + PATTERNS_BUDGET_MS;
    for (const rule of rules) {
        let violation: Violation | null;
        try {
            violation = check(rule, change, until);
        } catch (error) {
            console.error(`[rules] rule ${rule.id} could not be evaluated:`, error);
            violation = { rule, where: [], unreadable: true };
        }
        if (violation) violations.push({ ...violation, where: violation.where.slice(0, WHERE_MOST) });
    }
    return violations;
}
