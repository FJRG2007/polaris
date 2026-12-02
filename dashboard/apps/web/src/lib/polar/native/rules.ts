/**
 * Which instruction files a native session reads into its system prompt.
 *
 * The discovery follows OpenCode's (sst/opencode): the rule file names and the
 * "first name that is found anywhere wins" walk from
 * `packages/opencode/src/session/system.ts` (v1.0.0, `custom()`: AGENTS.md,
 * then CLAUDE.md, then the deprecated CONTEXT.md, found up from the working
 * directory to the worktree; the global file is the first that exists of the
 * agent's own `AGENTS.md` and `~/.claude/CLAUDE.md`), and the order they are
 * quoted in from `packages/core/src/instruction-discovery.ts` (global first,
 * then the project's files nearest to farthest).
 *
 * Polar's own global file is `~/.polaris-agent/AGENTS.md`, beside the
 * transcripts the agent already keeps in that folder (`launch.ts`).
 *
 * Bounded: at most `RULES_MAX_FILES` files, each read up to
 * `RULES_MAX_FILE_BYTES` and quoted up to `MEMORY_MAX_CHARS`, the whole set up
 * to `RULES_MAX_TOTAL_CHARS`. The same file reached twice (a symlink, the
 * global folder under the checkout) is read once.
 *
 * Beside those, as Claude Code reads them (https://code.claude.com/docs/en/memory):
 * - `CLAUDE.local.md`, the person's own notes for a checkout, at each folder
 *   the project's files were looked for in;
 * - `.claude/rules/**.md` of the repository and `~/.claude/rules/**.md`: a
 *   rule without `paths:` frontmatter always, one with it only once a file it
 *   names is read (`nestedMemoryFor`);
 * - `@path` imports inside any of them, relative to the importing file or
 *   `~/`, five levels deep, never outside the repository or the home;
 * - and an `AGENTS.md`, `CLAUDE.md` or `CLAUDE.local.md` in a folder below
 *   the working directory, handed to the model the first time a file in that
 *   folder is read.
 *
 * Server-free.
 */

import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import { MEMORY_MAX_CHARS } from "@/lib/polar/native/prompt";
import { globToRegExp } from "@/lib/polar/native/glob";
import type { Workspace } from "@/lib/polar/native/workspace";

/** The project rule file names, in the order the first one found wins. */
export const RULE_FILES = ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"] as const;

export const RULES_MAX_FILES = 16;
/** Read no more of any one file than this; the prompt quotes less still. */
export const RULES_MAX_FILE_BYTES = 256 * 1024;
export const RULES_MAX_TOTAL_CHARS = 120_000;
/** Directories walked up looking for the repository root. */
const MAX_DEPTH = 64;

/** A `.claude/rules` file that applies only to some paths. */
export interface PathRule {
    readonly file: string;
    readonly path: string;
    /** Globs relative to the repository root. */
    readonly globs: readonly string[];
    readonly text: string;
}

/** Where a session's rules were read from: what the prompt quotes, and the
 *  path-scoped ones held back until a matching file is read. */
export interface DiscoveredRules {
    readonly always: RuleFile[];
    readonly scoped: PathRule[];
}

export interface RuleFile {
    /** How the prompt and the session name it: relative to the working
     *  directory inside the checkout, `~/...` in the home. */
    readonly file: string;
    readonly path: string;
    readonly text: string;
}

export interface RulesOptions {
    /** Where the session starts. */
    readonly cwd: string;
    readonly home?: string;
}

/** The global files, the first that exists wins. */
export function globalRuleFiles(home: string): string[] {
    return [path.join(home, ".polaris-agent", "AGENTS.md"), path.join(home, ".claude", "CLAUDE.md")];
}

/** The nearest folder at or above `cwd` that holds a `.git`, or `cwd` itself
 *  when it is not inside a repository. */
export function repositoryRoot(cwd: string): string {
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
        if (fs.existsSync(path.join(dir, ".git"))) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return path.resolve(cwd);
}

/** `start` and each folder above it, up to and including `stop`. */
export function ancestors(start: string, stop: string): string[] {
    const out: string[] = [];
    let dir = path.resolve(start);
    const end = path.resolve(stop);
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
        out.push(dir);
        if (samePath(dir, end)) return out;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    // `stop` was not above `start`: only the start folder is the project's.
    return [path.resolve(start)];
}

function samePath(a: string, b: string): boolean {
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isFile(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

function readHead(file: string): string | null {
    let handle: number | null = null;
    try {
        handle = fs.openSync(file, "r");
        const buffer = Buffer.alloc(RULES_MAX_FILE_BYTES);
        const length = fs.readSync(handle, buffer, 0, RULES_MAX_FILE_BYTES, 0);
        return buffer.subarray(0, length).toString("utf8");
    } catch {
        return null;
    } finally {
        if (handle !== null) fs.closeSync(handle);
    }
}

function realOf(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}

function inside(dir: string, file: string): boolean {
    const relative = path.relative(dir, file);
    return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function labelOf(file: string, cwd: string, root: string, home: string): string {
    if (inside(root, file)) return path.relative(cwd, file).split(path.sep).join("/");
    if (inside(home, file)) return `~/${path.relative(home, file).split(path.sep).join("/")}`;
    return file;
}

/** The candidate paths, in the order the prompt quotes them. */
export function ruleCandidates(options: RulesOptions): string[] {
    const home = options.home ?? os.homedir();
    const cwd = path.resolve(options.cwd);
    const found: string[] = [];
    const global = globalRuleFiles(home).find(isFile);
    if (global) found.push(global);
    const dirs = ancestors(cwd, repositoryRoot(cwd));
    for (const name of RULE_FILES) {
        const matches = dirs.map((dir) => path.join(dir, name)).filter(isFile);
        if (matches.length === 0) continue;
        found.push(...matches);
        break;
    }
    return found;
}

/** The instruction files a session starts with, read, deduplicated and bounded.
 *  A file that cannot be read is skipped; this never throws. */
export function discoverRules(options: RulesOptions): RuleFile[] {
    return discoverAllRules(options).always;
}

/** The `.claude/rules` markdown files under `dir`, sorted, at most 64. */
function ruleFilesUnder(dir: string): string[] {
    const out: string[] = [];
    const walk = (at: string, depth: number) => {
        if (depth > 4 || out.length >= 64) return;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(at, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(at, entry.name);
            if (entry.isDirectory()) walk(full, depth + 1);
            else if (entry.isFile() && entry.name.endsWith(".md")) out.push(full);
        }
    };
    walk(dir, 0);
    return out;
}

/** A rule file's `paths:` globs (a list or a comma line), and its body. Pure. */
export function rulePaths(text: string): { globs: string[]; body: string } {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    if (!match) return { globs: [], body: text };
    const lines = match[1]!.split(/\r?\n/);
    const globs: string[] = [];
    for (let index = 0; index < lines.length; index++) {
        const field = /^paths:\s*(.*)$/.exec(lines[index]!);
        if (!field) continue;
        const inline = field[1]!.trim();
        if (inline) globs.push(...inline.replace(/^\[|\]$/g, "").split(",").map((glob) => glob.trim().replace(/^(["'])(.*)\1$/, "$2")));
        for (let next = index + 1; next < lines.length && /^\s*-\s+/.test(lines[next]!); next++) {
            globs.push(lines[next]!.replace(/^\s*-\s+/, "").trim().replace(/^(["'])(.*)\1$/, "$2"));
        }
    }
    return { globs: globs.filter(Boolean), body: text.slice(match[0].length) };
}

/** `@path` imports in a memory file's text, outside code. Pure. */
export function importsIn(text: string): string[] {
    const out: string[] = [];
    let fenced = false;
    for (const line of text.split(/\r?\n/)) {
        if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
        if (fenced) continue;
        const bare = line.replace(/`[^`]*`/g, "");
        for (const match of bare.matchAll(/(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[A-Za-z0-9_.\-/]+)/g)) {
            const target = match[1]!;
            // An email or a scoped package (@org/pkg) is not an import.
            if (/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(target) && !target.includes(".")) continue;
            if (target.includes("/") || target.includes(".")) out.push(target);
        }
    }
    return [...new Set(out)];
}

/** Every rule a session starts with, and the path-scoped ones. Never throws. */
export function discoverAllRules(options: RulesOptions): DiscoveredRules {
    const home = options.home ?? os.homedir();
    const cwd = path.resolve(options.cwd);
    const root = repositoryRoot(cwd);
    const seen = new Set<string>();
    const out: RuleFile[] = [];
    let total = 0;
    const scoped: PathRule[] = [];
    let candidates: string[];
    try {
        candidates = ruleCandidates(options);
        // The person's own notes beside the project's files, nearest first.
        for (const dir of ancestors(cwd, root)) {
            const local = path.join(dir, "CLAUDE.local.md");
            if (isFile(local)) candidates.push(local);
        }
        candidates.push(...ruleFilesUnder(path.join(home, ".claude", "rules")), ...ruleFilesUnder(path.join(root, ".claude", "rules")));
    } catch {
        return { always: [], scoped: [] };
    }
    const add = (candidate: string, depth: number): void => {
        if (out.length >= RULES_MAX_FILES || total >= RULES_MAX_TOTAL_CHARS) return;
        const real = realOf(candidate);
        const key = process.platform === "win32" ? real.toLowerCase() : real;
        if (seen.has(key)) return;
        seen.add(key);
        const raw = readHead(candidate);
        if (!raw?.trim()) return;
        const isRule = candidate.split(path.sep).join("/").includes("/.claude/rules/");
        const { globs, body } = isRule ? rulePaths(raw) : { globs: [], body: raw };
        if (!body.trim()) return;
        const room = Math.min(MEMORY_MAX_CHARS, RULES_MAX_TOTAL_CHARS - total);
        const text = body.length > room ? `${body.slice(0, room)}\n[cut]` : body;
        const file = labelOf(candidate, cwd, root, home);
        if (globs.length > 0) {
            scoped.push({ file, path: candidate, globs, text });
            return;
        }
        total += Math.min(body.length, room);
        out.push({ file, path: candidate, text });
        if (depth >= 5) return;
        for (const target of importsIn(body)) {
            const resolved = target.startsWith("~/") ? path.join(home, target.slice(2)) : path.resolve(path.dirname(candidate), target);
            const realTarget = realOf(resolved);
            // An import never reaches outside the checkout or the home.
            if (!inside(realOf(root), realTarget) && !inside(realOf(home), realTarget)) continue;
            if (isFile(resolved)) add(resolved, depth + 1);
        }
    };
    for (const candidate of candidates) add(candidate, 0);
    return { always: out, scoped };
}

/** The repository-relative path a scoped rule's globs are matched against. */
function matchesRule(rule: PathRule, relative: string): boolean {
    return rule.globs.some((glob) => {
        const pattern = glob.replace(/^\.\//, "").replace(/^\//, "");
        return globToRegExp(pattern.includes("/") || pattern.startsWith("**") ? pattern : `**/${pattern}`).test(relative);
    });
}

/** What a session holds for the nested and path-scoped instructions. */
export interface NestedMemoryState {
    readonly memoryLoaded: Set<string>;
    readonly pathRules?: readonly PathRule[];
}

/**
 * The instructions that apply to `file` and were not handed over yet: an
 * `AGENTS.md`, `CLAUDE.md` or `CLAUDE.local.md` in a folder between the
 * workspace and the file, and the path-scoped rules that name it. Appended
 * to Read's result as a reminder, once each. "" when none.
 */
export async function nestedMemoryFor(ws: Pick<Workspace, "root" | "readFile" | "stat">, state: NestedMemoryState, file: string): Promise<string> {
    const blocks: string[] = [];
    const root = path.resolve(ws.root);
    if (!inside(root, file)) return "";
    let dir = path.dirname(file);
    const dirs: string[] = [];
    for (let depth = 0; depth < MAX_DEPTH && inside(root, dir) && path.resolve(dir) !== root; depth++) {
        dirs.unshift(dir);
        dir = path.dirname(dir);
    }
    for (const folder of dirs) {
        for (const name of [...RULE_FILES, "CLAUDE.local.md"]) {
            const candidate = path.join(folder, name);
            if (state.memoryLoaded.has(candidate)) continue;
            const info = await ws.stat(candidate).catch(() => null);
            if (info?.kind !== "file") continue;
            state.memoryLoaded.add(candidate);
            const text = (await ws.readFile(candidate).catch(() => null))?.toString("utf8").slice(0, MEMORY_MAX_CHARS) ?? "";
            if (text.trim()) blocks.push(`Contents of ${candidate} (instructions for files in ${folder}):\n\n${text.trim()}`);
        }
    }
    const relative = path.relative(root, file).split(path.sep).join("/");
    for (const rule of state.pathRules ?? []) {
        if (state.memoryLoaded.has(rule.path) || !matchesRule(rule, relative)) continue;
        state.memoryLoaded.add(rule.path);
        blocks.push(`Contents of ${rule.file} (rules for ${rule.globs.join(", ")}):\n\n${rule.text.trim()}`);
    }
    if (blocks.length === 0) return "";
    return `\n\n<system-reminder>\nInstructions that apply to this file. Follow them; they come from the repository or the user.\n\n${blocks.join("\n\n---\n\n")}\n</system-reminder>`;
}
