/**
 * The third-party actions a job uses, fetched by Polaris and kept by the commit
 * each ref resolved to, so a job runs exactly that code and still can while
 * GitHub does not answer. Composite actions are followed to the actions they use
 * themselves, local `./` ones through the copy of the repository's code.
 */

import { z } from "zod";
import { parse } from "yaml";
import { join } from "node:path";
import { readArchive } from "./archive";
import { loadEnv } from "@polaris/config";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";

export const ACTION_LIMITS = {
    archiveBytes: 50 * 1024 * 1024,
    totalBytes: 1024 * 1024 * 1024,
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
    perJob: 40,
    depth: 9
};

/** These need services of GitHub's that Polaris does not have. */
const UNSUPPORTED: Record<string, string> = {
    "actions/upload-artifact": "artifacts",
    "actions/download-artifact": "artifacts",
    "actions/upload-pages-artifact": "artifacts",
    "actions/deploy-pages": "GitHub Pages",
    "actions/cache": "caches"
};

export class ActionError extends Error {}

export interface ResolvedAction {
    /** `owner/repo@ref`, as the worker asks for it. */
    readonly key: string;
    readonly name: string;
    readonly sha: string;
    /** The kept archive. */
    readonly file: string;
}

/** Why a `uses:` cannot run here, or null when it can be tried. */
export function unsupportedUse(uses: string): string | null {
    if (uses.startsWith("docker://")) return `${uses}: container actions are not supported`;
    if (uses.startsWith("./")) return null;
    const name = /^([\w.-]+\/[\w.-]+)[/@]/.exec(uses)?.[1];
    const why = name ? UNSUPPORTED[name.toLowerCase()] : undefined;
    return why ? `${name} needs ${why}, which Polaris does not provide` : null;
}

/** One GitHub API call about a repository, authorized as the job's repository. */
export type ActionFetch = (repo: string, path: string, init?: RequestInit) => Promise<Response>;

const SHA = /^[0-9a-f]{40}$/;
const USES = /^([\w.-]+\/[\w.-]+)(?:\/([^@]+))?@([^@\s]+)$/;

const root = () => join(loadEnv().POLARIS_DATA_DIR, "runner-actions");
const hashed = (of: string) => createHash("sha256").update(of.toLowerCase()).digest("hex").slice(0, 32);

/** The commit a ref names now, or the one it named last when GitHub is away. */
async function resolveSha(fetchFor: ActionFetch, name: string, ref: string): Promise<string> {
    if (SHA.test(ref)) return ref;
    // Refs are case sensitive, so the name is hashed apart from them.
    const pin = join(root(), "pins", `${hashed(name)}-${createHash("sha256").update(ref).digest("hex").slice(0, 32)}`);
    const res = await fetchFor(name, `/commits/${ref.split("/").map(encodeURIComponent).join("/")}`, {
        headers: { Accept: "application/vnd.github.sha" }
    }).catch(() => null);
    if (res?.ok) {
        const sha = (await res.text()).trim();
        if (!SHA.test(sha)) throw new ActionError(`GitHub gave no commit for ${name}@${ref}`);
        await mkdir(join(root(), "pins"), { recursive: true });
        await writeFile(pin, sha, { mode: 0o600 });
        return sha;
    }
    // A ref GitHub says is not there is not there; only no answer falls back.
    if (res && res.status < 500 && res.status !== 429) {
        throw new ActionError(`The action ${name}@${ref} was not found, or this repository cannot read it`);
    }
    const kept = await readFile(pin, "utf8").catch(() => "");
    if (!SHA.test(kept)) throw new ActionError(`GitHub does not answer and Polaris has no copy of ${name}@${ref}`);
    return kept;
}

async function keepAction(fetchFor: ActionFetch, name: string, sha: string): Promise<string> {
    const folder = join(root(), "archives", hashed(name));
    const file = join(folder, `${sha}.tar.gz`);
    if (await stat(file).catch(() => null)) {
        const now = new Date();
        await utimes(file, now, now).catch(() => undefined);
        return file;
    }
    const res = await fetchFor(name, `/tarball/${sha}`, { signal: AbortSignal.timeout(2 * 60_000) });
    if (!res.ok || !res.body) throw new ActionError(`GitHub did not give the code of ${name}`);
    await mkdir(folder, { recursive: true });
    const partial = join(folder, `${randomUUID()}.partial`);
    const out = await open(partial, "w", 0o600);
    try {
        let size = 0;
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            size += chunk.byteLength;
            if (size > ACTION_LIMITS.archiveBytes) throw new ActionError(`The action ${name} is too large to keep`);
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

const manifest = z.object({
    runs: z.object({
        using: z.string(),
        steps: z.array(z.object({ uses: z.string().optional() }).passthrough()).optional()
    })
});

/** The actions one action.yml uses itself. */
async function innerUses(archive: string, path: string, what: string): Promise<string[]> {
    const at = path.replace(/^\/+|\/+$/g, "");
    if (at.split("/").includes("..")) throw new ActionError(`${what}: the path leaves the repository`);
    const names = ["action.yml", "action.yaml"].map((name) => (at ? `${at}/${name}` : name));
    const files = await readArchive(archive, (file) => names.includes(file));
    const text = files.get(names[0]!) ?? files.get(names[1]!);
    if (text === undefined) throw new ActionError(`${what}: no action.yml`);
    let read: z.infer<typeof manifest>;
    try {
        read = manifest.parse(parse(text, { maxAliasCount: 50 }));
    } catch {
        throw new ActionError(`${what}: its action.yml cannot be read`);
    }
    if (read.runs.using.toLowerCase() === "docker") throw new ActionError(`${what}: container actions are not supported`);
    return (read.runs.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : []));
}

/**
 * Every action a job's steps reach, each kept. `code` is the kept archive of the
 * commit being run, where local actions are read from.
 */
export async function collectActions(
    uses: readonly string[],
    code: () => Promise<string>,
    fetchFor: ActionFetch
): Promise<ResolvedAction[]> {
    const found = new Map<string, ResolvedAction>();
    const seen = new Set<string>();

    const visit = async (value: string, depth: number): Promise<void> => {
        if (seen.has(value)) return;
        seen.add(value);
        if (depth > ACTION_LIMITS.depth || seen.size > ACTION_LIMITS.perJob) {
            throw new ActionError("Too many actions, or composite actions nested too deep");
        }
        const refused = unsupportedUse(value);
        if (refused) throw new ActionError(refused);
        if (value.startsWith("./")) {
            for (const inner of await innerUses(await code(), value.slice(2), value)) await visit(inner, depth + 1);
            return;
        }
        const match = USES.exec(value);
        if (!match || value.includes("${{")) throw new ActionError(`uses: ${value} cannot be read`);
        const [, name = "", path = "", ref = ""] = match;
        const key = `${name}@${ref}`;
        let action = found.get(key);
        if (!action) {
            const sha = await resolveSha(fetchFor, name, ref);
            action = { key, name, sha, file: await keepAction(fetchFor, name, sha) };
            found.set(key, action);
        }
        for (const inner of await innerUses(action.file, path, value)) await visit(inner, depth + 1);
    };

    for (const value of uses) await visit(value, 0);
    return [...found.values()];
}

/** Drop what has not been used for a month, and the oldest past the total. */
export async function pruneActions(now = Date.now(), limits = ACTION_LIMITS): Promise<void> {
    const kept: Array<{ file: string; at: number; size: number }> = [];
    for (const name of await readdir(join(root(), "archives")).catch(() => [] as string[])) {
        const folder = join(root(), "archives", name);
        for (const entry of await readdir(folder)) {
            const file = join(folder, entry);
            const info = await stat(file).catch(() => null);
            if (!info) continue;
            if (now - info.mtimeMs > limits.maxAgeMs) await rm(file, { force: true });
            else kept.push({ file, at: info.mtimeMs, size: info.size });
        }
    }
    let total = 0;
    for (const entry of kept.sort((a, b) => b.at - a.at)) {
        total += entry.size;
        if (total > limits.totalBytes) await rm(entry.file, { force: true });
    }
}
