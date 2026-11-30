/**
 * Polaris writes US English in its prose as well as on its screens.
 *
 * "Organisation escrow" reached a commit, a vulnerability record and its file
 * name after the catalogs were already guarded, because nothing read the docs
 * or the comments. This reads every Markdown file Polaris wrote and the
 * comments in its code - the dashboard's apps and packages, the desktop app,
 * the device plugins and the Rust crates - and fails on a British spelling with
 * the file, the line and the word to write instead.
 *
 * Only prose is read. Code spans, fenced blocks, links, quoted values and paths
 * are left alone, because an identifier, a stored status ("cancelled" in a
 * database row) or a protocol field keeps the spelling the other side expects.
 *
 * Code Polaris did not write keeps its authors' spelling: the vendored and
 * ported packages (their package.json says so), every `vendor/` directory, and
 * the terminal, a Warp fork whose own docs are read but whose sources are
 * upstream's. A proper name that looks British goes in `ALLOWED`.
 */

import { usSpelling } from "./british-words";
import { describe, expect, it } from "vitest";
import { resolve, join, relative } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const REPO = resolve(__dirname, "../../../../..");

/** Directories never read, wherever they appear. */
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "out", ".next", ".turbo", "target", "coverage", "__snapshots__", ".git", ".claude"]);

/** Files that spell the British forms on purpose: the word lists and the tests that feed them. */
const SKIP_FILES = new Set([
    "CLAUDE.md",
    "dashboard/apps/web/test/i18n/american-english.test.ts",
    "dashboard/apps/web/test/i18n/american-spelling.test.ts",
    "dashboard/apps/web/test/i18n/british-words.ts",
    "dashboard/apps/web/test/i18n/locale.test.ts",
    "dashboard/apps/web/test/chat/group-friends.test.ts",
    "dashboard/apps/web/test/mail/sender-domain.test.ts",
    "dashboard/packages/core/test/i18n.test.ts"
]);

/** Proper names and quoted titles that are right as written. */
const ALLOWED = ["Spectre", "Calibre", "Greyhound", "MAJESTIC THEATRE", "A Complete Catalogue", "Data Centre"];

const CODE = /\.(m|c)?[jt]sx?$|\.rs$|\.s?css$|\.prisma$/;

/** The packages under dashboard/ that are a copy of someone else's code. */
function thirdPartyPackages(): Set<string> {
    const out = new Set(["dashboard/packages/diagrams"]);
    for (const group of ["apps", "packages"])
        for (const name of readdirSync(join(REPO, "dashboard", group))) {
            const manifest = join(REPO, "dashboard", group, name, "package.json");
            if (!existsSync(manifest)) continue;
            const description = String(JSON.parse(readFileSync(manifest, "utf8")).description ?? "");
            if (/ported from|vendored/i.test(description)) out.add(`dashboard/${group}/${name}`);
        }
    return out;
}

function walk(dir: string, keep: (file: string) => boolean, out: string[]): void {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, keep, out);
        else if (keep(path)) out.push(relative(REPO, path).replace(/\\/g, "/"));
    }
}

/** Every file this guard reads, relative to the repository. */
function files(): string[] {
    const skipped = thirdPartyPackages();
    const out: string[] = [];
    walk(REPO, (path) => path.endsWith(".md"), out);
    for (const root of ["clients", "crates"]) walk(join(REPO, root), (path) => CODE.test(path), out);
    walk(join(REPO, "dashboard/packages/db/prisma"), (path) => path.endsWith(".prisma"), out);
    for (const group of ["apps", "packages"])
        for (const name of readdirSync(join(REPO, "dashboard", group)))
            for (const sub of ["src", "test"]) walk(join(REPO, "dashboard", group, name, sub), (path) => CODE.test(path), out);
    const terminalOwn = (file: string) => file === "clients/terminal/README.md" || file.startsWith("clients/terminal/docs/");
    return [...new Set(out)]
        .filter((file) => !SKIP_FILES.has(file))
        .filter((file) => ![...skipped].some((dir) => file.startsWith(`${dir}/`)))
        .filter((file) => !file.startsWith("clients/terminal/") || terminalOwn(file))
        .sort();
}

/** `[line, text]` for each line of prose: Markdown outside code, or a comment in code. */
function prose(file: string, source: string): Array<[number, string]> {
    const out: Array<[number, string]> = [];
    const lines = source.split(/\r?\n/);
    if (file.endsWith(".md")) {
        let fence: string | null = null;
        lines.forEach((line, i) => {
            const open = /^\s*(```|~~~)/.exec(line);
            if (open) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : open[1];
            else if (!fence && !/^( {4}|\t)/.test(line)) out.push([i + 1, line.replace(/\|/g, " ")]);
        });
        return out;
    }
    lines.forEach((line, i) => {
        const own = /^\s*(?:\/\/+!?|\/\*+|\*(?!\/))(.*)$/.exec(line);
        const trailing = /\s\/\/\s(.*)$/.exec(line);
        const text = own?.[1] ?? trailing?.[1];
        if (text) out.push([i + 1, text.replace(/\*\/.*$/, "")]);
    });
    return out;
}

/** The British words in one line of prose, with what to write instead. */
export function britishProse(text: string): Array<[string, string]> {
    const masked = new Array<boolean>(text.length).fill(false);
    const mask = (from: number, length: number) => masked.fill(true, from, from + length);
    for (const re of [/`[^`]*`/g, /https?:\/\/\S+/g, /\]\([^)]*\)/g, /<[^>]*>/g, /(["'])[\w.-]+\1/g, /(?<=\|\s*)\w+|\w+(?=\s*\|)/g])
        for (const m of text.matchAll(re)) mask(m.index, m[0].length);
    for (const phrase of ALLOWED) for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1)) mask(at, phrase.length);
    const found: Array<[string, string]> = [];
    for (const m of text.matchAll(/[A-Za-z]+/g)) {
        const word = m[0], at = m.index;
        if (masked[at]) continue;
        const before = text[at - 1] ?? " ", after = text[at + word.length] ?? " ", next = text[at + word.length + 1] ?? " ";
        if (/[\w$@#/\\.-]/.test(before) || /[\w$(/\\-]/.test(after) || (after === "." && /\w/.test(next))) continue;
        const lower = word.toLowerCase();
        if (word !== lower && word !== word.toUpperCase() && word.slice(1) !== lower.slice(1)) continue;
        const us = usSpelling(lower);
        if (us) found.push([word, us]);
    }
    return found;
}

describe("US English in docs and comments", () => {
    const all = files();

    it("reads the docs and the code Polaris wrote, and none it did not", () => {
        expect(all.length).toBeGreaterThan(5000);
        expect(all).toContain("docs/vulnerabilities/VULN-0056-sealed-chat-organization-escrow.md");
        expect(all).toContain("dashboard/apps/web/src/lib/traefik-dynamic.ts");
        expect(all).toContain("crates/polaris-hostd/src/deploy.rs");
        expect(all.some((file) => file.startsWith("dashboard/packages/genoffice-docs/"))).toBe(false);
        expect(all.some((file) => file.startsWith("clients/terminal/app/"))).toBe(false);
    });

    it("spells every line of prose the US way", () => {
        const found: string[] = [];
        for (const file of all)
            for (const [line, text] of prose(file, readFileSync(join(REPO, file), "utf8")))
                for (const [word, us] of britishProse(text)) found.push(`${file}:${line}: "${word}" -> "${us}"`);
        expect(found).toEqual([]);
    });

    it("catches British prose and leaves code, values and names alone", () => {
        expect(britishProse("Organisation escrow for a sealed chat")).toEqual([["Organisation", "organization"]]);
        expect(britishProse("The run was cancelled, so the colour stays grey.")).toEqual([
            ["cancelled", "canceled"],
            ["colour", "color"],
            ["grey", "gray"]
        ]);
        expect(britishProse("The behaviour of the catalogue is recognised by its neighbours")).toHaveLength(4);
        expect(britishProse("Its status is \"cancelled\" in the row, `colour` in the API")).toEqual([]);
        expect(britishProse("queued | running | cancelled")).toEqual([]);
        expect(britishProse("see model-catalogue.ts and lib/colour")).toEqual([]);
        expect(britishProse("Spectre and Calibre are names; otherwise advise the sunrise")).toEqual([]);
        expect(britishProse("A timer tick, kept till it fires")).toEqual([]);
    });
});
