#!/usr/bin/env node
/**
 * Split an app's inline manifest into the layout `app-package.mjs` reads.
 *
 *   node scripts/app-manifest-split.mjs <app-dir> [--lines <n>] [--keep <key,...>] [--dry-run]
 *
 * - Every localized text (an object of `<locale>: string`) moves to
 *   `manifest/locales/<locale>.json`, and the manifest keeps `%key%` in its place.
 * - Every top-level section longer than `--lines` (default 40) when written out
 *   moves to its own file: `manifest/catalog/<key>.json`,
 *   `manifest/integrations/<key>.json`, `manifest/<key>.json`.
 *
 * `--keep` leaves top-level sections exactly as written: the ones the app's own
 * code reads by importing its package.json, which sees the file as it is on disk.
 *
 * Refuses to write unless the assembled result is identical, byte for byte as
 * JSON, to the manifest it started from.
 */

import { dirname, join, resolve } from "node:path";
import { assembleAppPackage } from "./app-package.mjs";
import { pathToFileURL } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const LOCALE = /^[a-z]{2,3}-[A-Z]{2}$/;
const KEPT_INLINE = new Set(["id", "hostApi", "extension", "slot", "prepare", "assets", "locales"]);
const ID_FIELDS = ["id", "key", "type", "name", "event"];
const SAFE = /^[A-Za-z0-9_.:-]{1,64}$/;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isText = (value) =>
    isObject(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([key, text]) => LOCALE.test(key) && typeof text === "string");

/** The path segment that names an array item: its own id when it has a unique one. */
function segmentOf(list, index) {
    const item = list[index];
    for (const field of ID_FIELDS) {
        const id = isObject(item) ? item[field] : undefined;
        if (typeof id === "string" && SAFE.test(id)) {
            const twins = list.filter((one) => isObject(one) && one[field] === id).length;
            if (twins === 1) return id;
        }
    }
    return String(index);
}

/** Move every localized text under `value` into `texts`, leaving `%key%`. */
function lift(value, path, texts) {
    if (typeof value === "string" && /^%[A-Za-z0-9_.:-]+%$/.test(value)) {
        throw new Error(`${path.join(".")}: a literal "${value}" would read as a text reference`);
    }
    if (Array.isArray(value)) {
        return value.map((one, index) => lift(one, [...path, segmentOf(value, index)], texts));
    }
    if (!isObject(value)) return value;
    if (isText(value)) {
        let key = path.join(".").replace(/[^A-Za-z0-9_.:-]/g, "_");
        while (key in texts.taken) key += "_";
        texts.taken[key] = true;
        for (const [locale, text] of Object.entries(value)) (texts.by[locale] ??= {})[key] = text;
        return `%${key}%`;
    }
    return Object.fromEntries(
        Object.entries(value).map(([key, one]) => [key, lift(one, [...path, key], texts)])
    );
}

const lines = (value) => JSON.stringify(value, null, 4).split("\n").length;
const write = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 4)}\n`);
};

/**
 * The files a split writes, by path relative to the app folder, and the new
 * package.json. Pure: nothing is written.
 */
export function splitManifest(pkg, { minLines = 40, keep = [] } = {}) {
    const polaris = pkg.polaris;
    if (!isObject(polaris)) throw new Error("no polaris manifest to split");
    if (polaris.locales !== undefined) throw new Error("the manifest is already split");
    const texts = { by: {}, taken: {} };
    const lifted = Object.fromEntries(
        Object.entries(polaris).map(([key, value]) => [
            key,
            keep.includes(key) ? value : lift(value, [key], texts)
        ])
    );
    const files = {};
    const out = {};
    const move = (value, file) => {
        files[file] = value;
        return { $ref: file };
    };
    for (const [key, value] of Object.entries(lifted)) {
        if (
            KEPT_INLINE.has(key) ||
            keep.includes(key) ||
            value === null ||
            typeof value !== "object"
        ) {
            out[key] = value;
        } else if (!Array.isArray(value) && (key === "catalog" || key === "integrations")) {
            out[key] = Object.fromEntries(
                Object.entries(value).map(([name, part]) => [
                    name,
                    part !== null && typeof part === "object" && lines(part) > minLines
                        ? move(part, `manifest/${key}/${name}.json`)
                        : part
                ])
            );
        } else {
            out[key] = lines(value) > minLines ? move(value, `manifest/${key}.json`) : value;
        }
    }
    const withLocales = {};
    for (const [key, value] of Object.entries(out)) {
        withLocales[key] = value;
        if (key === "id") withLocales.locales = "manifest/locales";
    }
    for (const [locale, map] of Object.entries(texts.by)) {
        files[`manifest/locales/${locale}.json`] = map;
    }
    return { files, pkg: { ...pkg, polaris: withLocales } };
}

function main() {
    const args = process.argv.slice(2);
    const dry = args.includes("--dry-run");
    const at = args.indexOf("--lines");
    const minLines = at >= 0 ? Number(args.splice(at, 2)[1]) : 40;
    const kept = args.indexOf("--keep");
    const keep = kept >= 0 ? args.splice(kept, 2)[1].split(",") : [];
    const dir = resolve(args.find((arg) => !arg.startsWith("--")) ?? "");
    const original = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const { files, pkg } = splitManifest(original, { minLines, keep });
    const probe = assembleFromMemory(pkg, files);
    if (JSON.stringify(probe.polaris) !== JSON.stringify(original.polaris)) {
        throw new Error("the split does not assemble back to the same manifest; nothing written");
    }
    if (dry) {
        process.stdout.write(`would write ${Object.keys(files).length} file(s)\n`);
        return;
    }
    for (const [file, value] of Object.entries(files)) write(join(dir, file), value);
    write(join(dir, "package.json"), pkg);
    // And once more from what is now on disk.
    const again = assembleAppPackage(
        JSON.parse(readFileSync(join(dir, "package.json"), "utf8")),
        dir
    );
    if (JSON.stringify(again.polaris) !== JSON.stringify(original.polaris)) {
        throw new Error("the files written do not assemble back to the same manifest");
    }
    process.stdout.write(`wrote ${Object.keys(files).length} file(s) under ${dir}\n`);
}

/** `assembleAppPackage` over files held in memory instead of a folder. */
function assembleFromMemory(pkg, files) {
    const root = mkdtempSync(join(tmpdir(), "app-split-"));
    try {
        for (const [file, value] of Object.entries(files)) write(join(root, file), value);
        return assembleAppPackage(pkg, root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    try {
        main();
    } catch (error) {
        process.stderr.write(`${error.stack ?? error}\n`);
        process.exit(1);
    }
}
