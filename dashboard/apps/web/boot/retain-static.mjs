/**
 * Keeps the previous builds' scripts and styles being served after an update.
 *
 * A tab opened before an update asks for the files of the build it was drawn by,
 * by names that build gave them, and a new container only has its own. So every
 * boot puts this image's `.next/static` into a history on the data volume and
 * copies back the files of the last few builds beside its own. It runs before
 * the server starts, because Next lists that folder once, at start.
 *
 * The files carried over are listed in `.next/retained-static.json`, so the
 * integrity self check does not read them as files added to this build.
 */

import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";

/** Builds kept, this one included: a tab survives this many minus one updates. */
export const BUILDS_KEPT = 4;

/** Which of `builds` stay and which files nothing that stays still names. */
export function planRetention(builds, keep = BUILDS_KEPT) {
    const newest = [...builds].sort((a, b) => b.at - a.at);
    const kept = newest.slice(0, keep);
    const dropped = newest.slice(keep);
    const wanted = new Set(kept.flatMap((build) => build.files));
    const orphans = new Set(dropped.flatMap((build) => build.files).filter((f) => !wanted.has(f)));
    return { kept, dropped, wanted: [...wanted], orphans: [...orphans] };
}

async function listFiles(root) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
}

async function readJson(path) {
    try {
        return JSON.parse(await readFile(path, "utf8"));
    } catch {
        return null;
    }
}

/** A copy that is either whole or not there. */
async function place(from, to) {
    await mkdir(dirname(to), { recursive: true });
    const temporary = `${to}.${process.pid}.tmp`;
    await copyFile(from, temporary);
    await rename(temporary, to);
}

/** Publish this build's files to `history` and bring the kept ones into `.next/static`. */
export async function retainStatic({ next, history, now = Date.now(), keep = BUILDS_KEPT }) {
    const served = join(next, "static");
    const listPath = join(next, "retained-static.json");
    // A restarted container already holds what an earlier boot carried over.
    const carried = new Set((await readJson(listPath)) ?? []);
    const own = (await listFiles(served)).filter((file) => !carried.has(file)).sort();

    const pool = join(history, "files");
    const manifests = join(history, "builds");
    await mkdir(manifests, { recursive: true });
    for (const file of own) {
        if (!existsSync(join(pool, file))) await place(join(served, file), join(pool, file));
    }
    const id = createHash("sha256").update(own.join("\n")).digest("hex").slice(0, 16);
    await writeFile(join(manifests, `${id}.json`), JSON.stringify({ at: now, files: own }));

    const builds = [];
    for (const name of await readdir(manifests)) {
        const stored = await readJson(join(manifests, name));
        if (stored && Array.isArray(stored.files)) builds.push({ ...stored, name });
    }
    const plan = planRetention(builds, keep);
    for (const build of plan.dropped) await rm(join(manifests, build.name), { force: true });
    for (const file of plan.orphans) await rm(join(pool, file), { force: true });

    const mine = new Set(own);
    const brought = plan.wanted.filter((file) => !mine.has(file) && existsSync(join(pool, file)));
    // Listed before copying, so a boot cut short never leaves an unlisted one.
    await writeFile(listPath, JSON.stringify(brought));
    for (const file of brought) {
        if (!existsSync(join(served, file))) await place(join(pool, file), join(served, file));
    }
    return { own: own.length, carried: brought.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const web = join(dirname(process.argv[1]), "..");
    const data = process.env.POLARIS_DATA_DIR || "/var/lib/polaris";
    try {
        const result = await retainStatic({
            next: join(web, ".next"),
            history: join(data, "static-history")
        });
        console.log(`polaris: serving ${result.carried} files of earlier builds beside this one`);
    } catch (error) {
        console.error(`polaris: could not keep earlier builds' files: ${error.message}`);
    }
}
