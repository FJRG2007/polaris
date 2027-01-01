/**
 * Whether a Polaris page runs the code Polaris built.
 *
 * Every published build has a signed manifest of the files of code its web
 * server serves (dashboard/scripts/integrity-manifest.mjs), published by CI on
 * the repository's `integrity` branch under the build stamp `/api/version`
 * answers. A checker - the browser extension, the desktop app - hashes what a
 * page loaded from its own origin and asks {@link judge} for the verdict.
 *
 * The manifest is fetched from GitHub, never from the server being checked: a
 * server that was changed would hand over a manifest that agrees with it.
 * See docs/integrity.md for what this does and does not catch.
 */

import { z } from "zod";
import { responseDigest, servedPath, type CheckedFile } from "./integrity-paths";

export {
    CODE_EXTENSIONS,
    checkedPath,
    isCodeResponse,
    responseDigest,
    servedPath,
    sriDigest,
    type CheckedFile
} from "./integrity-paths";

/** Where CI publishes the manifests (`.github/workflows/dashboard-publish.yml`). */
export const MANIFEST_BASE =
    "https://raw.githubusercontent.com/FJRG2007/polaris/integrity/manifests/";
/** The most of a manifest that is read. A build lists a few thousand files. */
export const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;

const stampSchema = z.string().regex(/^[0-9a-f]{16}$/);
const pathSchema = z.string().startsWith("/").max(1_024);

export const integrityManifestSchema = z.object({
    schema: z.literal(1),
    build: stampSchema,
    prefixes: z.array(pathSchema).max(16),
    files: z.record(pathSchema, z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/))
});

export type IntegrityManifest = z.infer<typeof integrityManifestSchema>;

export type IntegrityVerdict =
    | { readonly kind: "verified"; readonly build: string; readonly checked: number }
    | { readonly kind: "changed"; readonly build: string; readonly paths: readonly string[] }
    | {
          readonly kind: "unverifiable";
          readonly reason:
              "no-stamp" | "no-manifest" | "nothing-loaded" | "fetch-failed" | "stale-cache";
      };

/**
 * What a checker answers for a page. Besides a verdict on its code, "outdated":
 * every file matches the signed manifest of the build the page itself was served
 * by, and the server now runs a newer one - a tab left open across an update, or
 * the offline copy the service worker kept. That page is genuine; it wants a
 * reload, not a warning.
 */
export type PageVerdict =
    | IntegrityVerdict
    | {
          readonly kind: "outdated";
          readonly build: string;
          readonly current: string;
          readonly checked: number;
      };

/** The build stamp, when it is one; `/api/version` answers null on a source build. */
export function readStamp(value: unknown): string | null {
    const parsed = stampSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export function manifestUrl(stamp: string): string {
    return `${MANIFEST_BASE}${stamp}.json`;
}

/** A manifest, or null when the text is not one, or is one for another build. */
export function readManifest(text: string, stamp: string): IntegrityManifest | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const parsed = integrityManifestSchema.safeParse(raw);
    return parsed.success && parsed.data.build === stamp ? parsed.data : null;
}

/** Whether a path has to be on the list: under a prefix the build owns whole,
 *  or listed by name. Anything else (a route, an app bundle) is not checked. */
function accountable(manifest: IntegrityManifest, path: string): boolean {
    return path in manifest.files || manifest.prefixes.some((prefix) => path.startsWith(prefix));
}

/**
 * The verdict for a page. Changed when any file it loaded differs from the
 * manifest or is under a prefix the build owns without being listed. Never
 * "verified" without a manifest: an old server or a source build is "cannot
 * verify", which is not the same as safe and not the same as changed.
 */
export function judge(
    stamp: string | null,
    manifest: IntegrityManifest | null,
    files: readonly CheckedFile[]
): IntegrityVerdict {
    if (!stamp) return { kind: "unverifiable", reason: "no-stamp" };
    if (!manifest || manifest.build !== stamp)
        return { kind: "unverifiable", reason: "no-manifest" };
    const checked = files.filter((file) => accountable(manifest, file.path));
    if (checked.length === 0) return { kind: "unverifiable", reason: "nothing-loaded" };
    const paths = [
        ...new Set(
            checked
                .filter((file) => manifest.files[file.path] !== file.digest)
                .map((file) => file.path)
        )
    ].sort();
    return paths.length > 0
        ? { kind: "changed", build: stamp, paths }
        : { kind: "verified", build: stamp, checked: checked.length };
}

/** The most files one page may hand over: a dashboard page loads a few hundred. */
export const MAX_FILES = 2_000;
const TIMEOUT_MS = 10_000;
/** How many differing files are fetched again at once before a verdict. */
const FRESH_CONCURRENCY = 6;
/** A few servers, a few builds each, between restarts. */
const CACHE_ENTRIES = 8;
/**
 * How long GitHub's "no manifest for this build" is believed before it is asked
 * again. Not for good: a build's manifest can appear after a server already runs
 * it, and an answer kept for the life of the checker held every page of that
 * server to "changed" until the browser restarted (docs/bugs/BUG-0330).
 */
export const MISSING_MANIFEST_TTL_MS = 60_000;

/** How many of a server's recent builds are remembered: the one it runs, the
 *  one an update is replacing, and a little slack for a rollback. */
const BUILDS_KEPT = 4;

export type IntegrityFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Where a checker remembers the builds each server has answered `/api/version`
 * with, newest first. An update starts the new dashboard next to the old one and
 * the edge serves both until the old one retires (scripts/update.sh), so one page
 * can be handed files of both builds; remembering the old build is what lets its
 * files be recognized as genuine. The extension keeps this in session storage,
 * because its worker is stopped between pages (docs/bugs/BUG-0282).
 */
export interface BuildMemory {
    read(origin: string): Promise<readonly string[]>;
    write(origin: string, builds: readonly string[]): Promise<void>;
}

/** A {@link BuildMemory} that lives as long as the process does. */
export function memoryBuilds(): BuildMemory {
    const builds = new Map<string, readonly string[]>();
    return {
        read: async (origin) => builds.get(origin) ?? [],
        write: async (origin, list) => {
            builds.delete(origin);
            builds.set(origin, list);
            while (builds.size > CACHE_ENTRIES) builds.delete(builds.keys().next().value as string);
        }
    };
}

/** `builds` with `stamp` first, without repeats, cut to {@link BUILDS_KEPT}. */
export function withBuild(builds: readonly string[], stamp: string): string[] {
    return [stamp, ...builds.filter((build) => build !== stamp && readStamp(build))].slice(
        0,
        BUILDS_KEPT
    );
}

async function readCapped(response: Response, max: number): Promise<string | null> {
    const text = await response.text();
    return text.length > max ? null : text;
}

/** What a page said it loaded, kept to what it is allowed to say. */
export function readFiles(raw: unknown): CheckedFile[] | null {
    if (!Array.isArray(raw) || raw.length > MAX_FILES) return null;
    const files: CheckedFile[] = [];
    for (const entry of raw) {
        const path = (entry as { path?: unknown })?.path;
        const digest = (entry as { digest?: unknown })?.digest;
        if (typeof path !== "string" || typeof digest !== "string") return null;
        if (!path.startsWith("/") || path.length > 1_024 || digest.length > 100) return null;
        files.push({ path, digest });
    }
    return files;
}

export interface IntegrityChecker {
    /** The build stamp `origin` answers, or null when it answers none. */
    stamp(origin: string): Promise<string | null>;
    /** The signed manifest of a build, from GitHub; null when there is none. */
    manifest(stamp: string): Promise<IntegrityManifest | null>;
    /**
     * The verdict for files a page of `origin` loaded. `pageBuild` is the build
     * the page says it was served by; each page is judged against the manifest
     * of its own build, not of whatever the server runs by the time it asks.
     */
    check(origin: string, files: readonly CheckedFile[], pageBuild?: unknown): Promise<PageVerdict>;
    /** For tests: forget every manifest. */
    forget(): void;
}

/**
 * The checker the extension's worker and the desktop app's main process share.
 * The stamp is asked of the server; the manifest is fetched from GitHub, never
 * from the server, and kept per stamp because a build never changes. A server
 * or GitHub that cannot be reached is "cannot verify" rather than an error: a
 * page is not blocked for a network that failed, only for code that differs.
 */
export function createIntegrityChecker(
    fetcher: IntegrityFetch = (url, init) => fetch(url, init),
    builds: BuildMemory = memoryBuilds(),
    now: () => number = Date.now
): IntegrityChecker {
    /** A manifest per stamp, kept for good: a build never changes. */
    const manifests = new Map<string, IntegrityManifest | null>();
    /** When GitHub last said it has no manifest for a stamp. */
    const missing = new Map<string, number>();
    const remember = (stamp: string, manifest: IntegrityManifest | null): void => {
        missing.delete(stamp);
        manifests.delete(stamp);
        manifests.set(stamp, manifest);
        while (manifests.size > CACHE_ENTRIES)
            manifests.delete(manifests.keys().next().value as string);
    };
    const stamp = async (origin: string): Promise<string | null> => {
        const response = await fetcher(`${origin}/api/version`, {
            credentials: "omit",
            cache: "no-store",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        if (!response.ok) return null;
        const text = await readCapped(response, 4_096);
        if (text === null) return null;
        try {
            return readStamp((JSON.parse(text) as { build?: unknown }).build);
        } catch {
            return null;
        }
    };
    const manifest = async (build: string): Promise<IntegrityManifest | null> => {
        if (manifests.has(build)) return manifests.get(build) ?? null;
        const askedAt = missing.get(build);
        if (askedAt !== undefined && now() - askedAt < MISSING_MANIFEST_TTL_MS) return null;
        const response = await fetcher(manifestUrl(build), {
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        // A definite "there is none" is believed for a while; a failure is asked
        // again at once.
        if (response.status === 404) {
            missing.delete(build);
            missing.set(build, now());
            while (missing.size > CACHE_ENTRIES)
                missing.delete(missing.keys().next().value as string);
            return null;
        }
        if (!response.ok) throw new Error(`manifest answered ${response.status}`);
        const text = await readCapped(response, MANIFEST_MAX_BYTES);
        const found = text === null ? null : readManifest(text, build);
        remember(build, found);
        return found;
    };
    /** The builds `origin` has answered lately, newest first, `current` included. */
    const recentBuilds = async (
        origin: string,
        current: string | null
    ): Promise<readonly string[]> => {
        const known = await builds.read(origin).catch(() => []);
        if (!current || known[0] === current) return known;
        const updated = withBuild(known, current);
        await builds.write(origin, updated).catch(() => undefined);
        return updated;
    };
    /**
     * A "changed" verdict whose every differing file another build this server
     * answered lately lists with exactly that digest is a page put together from
     * two genuine builds: an update runs both behind the edge for a while
     * (docs/bugs/BUG-0282). That page wants a reload, not a warning. A file under
     * a prefix the build owns is named after its contents, so one the judged
     * build lists with other bytes keeps the warning; one outside them, like
     * /analytics.js, keeps its name from build to build (docs/bugs/BUG-0562). A
     * file no recent build has keeps the warning too.
     */
    const acrossBuilds = async (
        verdict: IntegrityVerdict,
        judged: IntegrityManifest | null,
        files: readonly CheckedFile[],
        recent: readonly string[]
    ): Promise<PageVerdict> => {
        if (verdict.kind !== "changed" || !judged) return verdict;
        const namedByContents = (path: string): boolean =>
            judged.prefixes.some((prefix) => path.startsWith(prefix));
        if (verdict.paths.some((path) => path in judged.files && namedByContents(path)))
            return verdict;
        const others: IntegrityManifest[] = [];
        for (const build of recent) {
            if (build === verdict.build) continue;
            const found = await manifest(build).catch(() => null);
            if (found) others.push(found);
        }
        let from: string | null = null;
        for (const path of verdict.paths) {
            const digests = files.filter((file) => file.path === path).map((file) => file.digest);
            const owner = others.find((other) =>
                digests.every((digest) => other.files[path] === digest)
            );
            if (!owner) return verdict;
            from ??= owner.build;
        }
        return from
            ? { kind: "outdated", build: from, current: verdict.build, checked: files.length }
            : verdict;
    };
    const run = async (
        origin: string,
        files: readonly CheckedFile[],
        pageBuild?: unknown
    ): Promise<PageVerdict> => {
        const current = await stamp(origin).catch(() => null);
        const recent = await recentBuilds(origin, current);
        const own = readStamp(pageBuild);
        if (own && own !== current) {
            let ownManifest: IntegrityManifest | null;
            try {
                ownManifest = await manifest(own);
            } catch {
                return judge(own, null, files);
            }
            // A build GitHub has no manifest for buys nothing: the page is
            // judged against the build the server runs, as one that names
            // none, so a made-up build is never a quieter verdict.
            if (ownManifest) {
                const verdict = await acrossBuilds(
                    judge(own, ownManifest, files),
                    ownManifest,
                    files,
                    recent
                );
                return verdict.kind === "verified" && current
                    ? { kind: "outdated", build: own, current, checked: verdict.checked }
                    : verdict;
            }
        }
        if (!current) return judge(null, null, files);
        const currentManifest = await manifest(current).catch(() => null);
        return acrossBuilds(judge(current, currentManifest, files), currentManifest, files, recent);
    };
    /**
     * A fresh copy of each differing file, never from a cache: the digest a page
     * sent came from its HTTP cache, which can hold a stale body or the page an
     * edge answered while the server restarted (docs/bugs/BUG-0421). "" when the
     * response is not that file, null when it could not be fetched at all.
     */
    const fresh = async (origin: string, path: string): Promise<string | null> => {
        try {
            const response = await fetcher(`${origin}${servedPath(path)}`, {
                credentials: "omit",
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            return await responseDigest(path, response);
        } catch {
            return null;
        }
    };
    return {
        stamp,
        manifest,
        async check(origin, files, pageBuild) {
            const verdict = await run(origin, files, pageBuild);
            if (verdict.kind !== "changed") return verdict;
            // Only files that still differ on a fresh, valid fetch count.
            const digests = new Map<string, string>();
            const queue = [...verdict.paths];
            let failed = false;
            const worker = async (): Promise<void> => {
                for (
                    let path = queue.shift();
                    path !== undefined && !failed;
                    path = queue.shift()
                ) {
                    const digest = await fresh(origin, path);
                    if (digest) digests.set(path, digest);
                    else failed = true;
                }
            };
            await Promise.all(
                Array.from({ length: Math.min(FRESH_CONCURRENCY, queue.length) }, worker)
            );
            if (failed) return { kind: "unverifiable", reason: "fetch-failed" };
            const contradicted = files.some(
                (file) => digests.has(file.path) && digests.get(file.path) !== file.digest
            );
            if (!contradicted) return verdict;
            const again = await run(
                origin,
                files.map((file) =>
                    digests.has(file.path)
                        ? { path: file.path, digest: digests.get(file.path) as string }
                        : file
                ),
                pageBuild
            );
            // The page ran bytes the server does not serve now: never vouched for, never a warning.
            return again.kind === "verified" || again.kind === "outdated"
                ? { kind: "unverifiable", reason: "stale-cache" }
                : again;
        },
        forget: () => manifests.clear()
    };
}
