/**
 * The copy of the code Polaris keeps for a run: the archive of each commit an
 * event named, taken while GitHub still answers. Bounded by size, count and age,
 * and removed with the repository's switch.
 */

import { join } from "node:path";
import { github } from "../ci-repos";
import { loadEnv } from "@polaris/config";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";

export const CODE_LIMITS = {
    archiveBytes: 200 * 1024 * 1024,
    totalBytes: 2 * 1024 * 1024 * 1024,
    perRepo: 10,
    maxAgeMs: 7 * 24 * 60 * 60 * 1000
};

const SHA = /^[0-9a-f]{40}$/;

const root = () => join(loadEnv().POLARIS_DATA_DIR, "runner-code");

/** Hashed, so no repository name ever shapes a path. */
const folderOf = (repoKey: string) => createHash("sha256").update(repoKey.toLowerCase()).digest("hex").slice(0, 32);

/** Where a commit's archive is kept, downloading it first when it is not there. */
export async function keepCommit(repoKey: string, sha: string, limit = CODE_LIMITS.archiveBytes): Promise<string> {
    if (!SHA.test(sha)) throw new Error("Not a commit");
    const folder = join(root(), folderOf(repoKey));
    const file = join(folder, `${sha}.tar.gz`);
    if (await stat(file).catch(() => null)) return file;

    const [owner = "", repo = ""] = repoKey.split("/");
    const res = await github({ owner, repo }, `/tarball/${sha}`, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    await mkdir(folder, { recursive: true });
    const partial = join(folder, `${randomUUID()}.partial`);
    const out = await open(partial, "w", 0o600);
    try {
        let size = 0;
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            size += chunk.byteLength;
            if (size > limit) throw new Error("The repository's archive is too large to keep");
            await out.write(chunk);
        }
        await out.close();
        await rename(partial, file);
    } catch (error) {
        await out.close().catch(() => undefined);
        await rm(partial, { force: true });
        throw error;
    }
    return file;
}

/** Drop what is old, over a repository's count or over the total, newest kept,
 *  and everything of a repository that is no longer switched on. */
export async function pruneCode(repoKeys: readonly string[], now = Date.now(), limits = CODE_LIMITS): Promise<void> {
    const wanted = new Set(repoKeys.map(folderOf));
    const folders = await readdir(root()).catch(() => [] as string[]);
    const kept: Array<{ file: string; at: number; size: number }> = [];
    for (const name of folders) {
        const folder = join(root(), name);
        if (!wanted.has(name)) {
            await rm(folder, { recursive: true, force: true });
            continue;
        }
        const files = [];
        for (const entry of await readdir(folder)) {
            const file = join(folder, entry);
            const info = await stat(file).catch(() => null);
            if (info) files.push({ file, at: info.mtimeMs, size: info.size });
        }
        files.sort((a, b) => b.at - a.at);
        for (const [index, entry] of files.entries()) {
            if (index < limits.perRepo && now - entry.at <= limits.maxAgeMs) kept.push(entry);
            else await rm(entry.file, { force: true });
        }
    }
    let total = 0;
    for (const entry of kept.sort((a, b) => b.at - a.at)) {
        total += entry.size;
        if (total > limits.totalBytes) await rm(entry.file, { force: true });
    }
}
