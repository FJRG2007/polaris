/**
 * GitHub's releases, however GitHub can be asked: for this app's own update,
 * and for the TV and device-app installs.
 *
 * The API is asked first. It allows sixty unauthenticated asks an hour per
 * public address, shared with everything behind it, so an app could be refused
 * all day and never hear of a release
 * (docs/bugs/desktop-and-clients/BUG-0474-desktop-update-check-api-quota.md).
 * When it does not answer, two things with no such quota do: the repository's
 * git endpoint names every `desktop-v` tag, and a release is published once its
 * `SHA256SUMS` downloads, which also names its files. `releases/latest` and
 * `releases.atom` are no use: the repository releases other products, and the
 * feed holds only the last ten of all of them. A release already known by its
 * tag, which may carry no `SHA256SUMS`, is read from the list of files its page
 * loads, with the SHA-256 of each.
 *
 * Free of Electron so the tests can run it.
 */

import { SETUP_EXE } from "./setup-install";
import { CHECKSUMS, newerRelease, parseChecksums, TAG_PREFIX, type Asset, type Release } from "./releases";

const TIMEOUT_MS = 15_000;
/** Tags newer than the running version that are tried, newest first: one still
 *  being built, or whose build failed, has no release. */
const MAX_CANDIDATES = 5;
/** The tags of one product and a checksums file are a line each. */
const MAX_TEXT = 512 * 1024;
const MIN_BACKOFF_MS = 60_000;
const DEFAULT_BACKOFF_MS = 60 * 60_000;
const MAX_BACKOFF_MS = 24 * 60 * 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface Source {
    readonly api: string;
    readonly git: string;
    readonly download: (tag: string) => string;
}

/** What the API answered: the response when it did, else why not. */
export type ApiAnswer = { readonly response: Response; } | { readonly status: number; } | { readonly error: unknown; };

/** The one way to ask the API: a refusal is remembered, so a spent quota is not
 *  asked again before GitHub says it may be. */
export function apiGate(now: () => number = Date.now) {
    let blocked: { readonly until: number; readonly status: number; } | null = null;
    return {
        async get(fetch: Fetch, url: string): Promise<ApiAnswer> {
            if (blocked && now() < blocked.until) return { status: blocked.status };
            try {
                const response = await fetch(url, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
                if (response.ok) return { response };
                const until = apiRetryAt(response.status, response.headers, now());
                blocked = until === null ? null : { until, status: response.status };
                return { status: response.status };
            } catch (error) {
                return { error };
            }
        },
        reset(): void {
            blocked = null;
        }
    };
}

/** Shared by the whole app: the quota is the address's, not a feature's. */
export const githubApi = apiGate();

export type Lookup =
    | {
          readonly ok: true;
          readonly via: "api" | "tags";
          readonly release: Release | null;
          /** What the API answered when the tags were used instead. */
          readonly apiStatus?: number;
      }
    /** Nothing answered: `status` when GitHub refused, else `error`. */
    | { readonly ok: false; readonly status?: number; readonly error?: unknown; };

/** When a refused API may be asked again, from `Retry-After` (seconds) or
 *  `x-ratelimit-reset` (epoch seconds); null when the refusal is not a limit. */
export function apiRetryAt(status: number, headers: Headers, now: number): number | null {
    if (status !== 403 && status !== 429) return null;
    const after = Number(headers.get("retry-after") ?? Number.NaN);
    const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset") ?? Number.NaN) : Number.NaN;
    let at = now + DEFAULT_BACKOFF_MS;
    if (Number.isFinite(after) && after >= 0) at = now + after * 1000;
    else if (Number.isFinite(reset)) at = reset * 1000;
    return Math.min(Math.max(at, now + MIN_BACKOFF_MS), now + MAX_BACKOFF_MS);
}

/** One git pkt-line: its length, itself included, in four hex digits. */
function packet(line: string): string {
    return `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
}

/** Git protocol v2 `ls-refs`, asking for one product's tags only. */
export function tagsRequest(prefix: string): string {
    return `${packet("command=ls-refs\n")}0001${packet(`ref-prefix refs/tags/${prefix}\n`)}0000`;
}

/** Dotted numbers compared part by part, so 3.10 is after 3.9. */
function compareDotted(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
        const difference = (left[at] ?? 0) - (right[at] ?? 0);
        if (difference) return difference;
    }
    return 0;
}

/** The versions of `prefix`'s tags that the answer names, newest first; only
 *  those after `current` when one is given. */
export function taggedVersions(refs: string, prefix: string, current: string | null): string[] {
    const found = [...refs.matchAll(new RegExp(` refs/tags/${prefix}(\\d+(?:\\.\\d+)*)\\s`, "g"))].map((match) => match[1] ?? "");
    return found.filter((version) => current === null || compareDotted(version, current) > 0).sort((a, b) => compareDotted(b, a));
}

class Refused extends Error {
    constructor(readonly status: number) {
        super(`GitHub answered ${status}`);
    }
}

async function text(response: Response): Promise<string> {
    if (!response.ok) throw new Refused(response.status);
    const body = await response.text();
    if (body.length > MAX_TEXT) throw new Error("The answer is larger than expected");
    return body;
}

/** A file's size without downloading it. */
async function sizeOf(fetch: Fetch, url: string): Promise<number> {
    const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Refused(response.status);
    const size = Number(response.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`No size for ${url}`);
    return size;
}

/** The newest published release of the product `prefix` tags, after `current`
 *  when one is given, with the names of its files; null when there is none. */
export async function publishedByTags(
    fetch: Fetch,
    source: Pick<Source, "git" | "download">,
    prefix: string,
    current: string | null
): Promise<{ readonly version: string; readonly tag: string; readonly names: readonly string[]; } | null> {
    const refs = await text(
        await fetch(source.git, {
            method: "POST",
            headers: {
                "git-protocol": "version=2",
                "content-type": "application/x-git-upload-pack-request",
                accept: "application/x-git-upload-pack-result"
            },
            body: tagsRequest(prefix),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        })
    );
    // Every answer ends in a flush packet; a page that is not one is not "no tags".
    if (!refs.endsWith("0000")) throw new Error("The list of tags is not one");
    for (const version of taggedVersions(refs, prefix, current).slice(0, MAX_CANDIDATES)) {
        const tag = `${prefix}${version}`;
        const sums = await fetch(`${source.download(tag)}/${CHECKSUMS}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        // Tagged but not released (yet).
        if (sums.status === 404) continue;
        return { version, tag, names: [...parseChecksums(await text(sums)).keys()] };
    }
    return null;
}

/** The SHA-256 a release's list of files (`releaseSource().files`) gives the
 *  file at `path`, or null when it lists no such file or no digest for it. */
export function listedDigest(html: string, path: string): string | null {
    const links = [...html.matchAll(/href="([^"]*\/releases\/download\/[^"]*)"/g)];
    const at = links.findIndex((link) => link[1] === path);
    if (at < 0) return null;
    // Up to the next file's link, so one file never takes another's digest.
    const own = html.slice(links[at]!.index, links[at + 1]?.index);
    return /sha256:([0-9a-f]{64})/.exec(own)?.[1] ?? null;
}

/** The size and SHA-256 of one file of a release, without the API. Null when
 *  the release does not list it with a digest. */
export async function listedFile(fetch: Fetch, list: string, url: string): Promise<{ readonly size: number; readonly sha256: string; } | null> {
    const html = await text(await fetch(list, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
    const sha256 = listedDigest(html, new URL(url).pathname);
    return sha256 ? { size: await sizeOf(fetch, url), sha256 } : null;
}

/** The newest release of this app after `current`, with the size of the files
 *  the update downloads itself and checks against it (`appimage.ts`). */
async function updateByTags(fetch: Fetch, source: Source, current: string): Promise<Release | null> {
    const found = await publishedByTags(fetch, source, TAG_PREFIX, current);
    if (!found) return null;
    const folder = source.download(found.tag);
    const assets: Asset[] = await Promise.all(
        found.names.map(async (name) => ({
            name,
            size: name === SETUP_EXE || name.endsWith(".AppImage") ? await sizeOf(fetch, `${folder}/${encodeURIComponent(name)}`) : 0
        }))
    );
    return { version: found.version, tag: found.tag, assets };
}

/** The update check: the API, and the tags when it does not answer. */
export function releaseLookup(source: Source, fetch: Fetch, api = githubApi): (current: string) => Promise<Lookup> {
    return async (current) => {
        const answer = await api.get(fetch, source.api);
        let apiError: unknown = "error" in answer ? answer.error : undefined;
        if ("response" in answer) {
            try {
                return { ok: true, via: "api", release: newerRelease(await answer.response.json(), current) };
            } catch (caught) {
                apiError = caught;
            }
        }
        const apiStatus = "status" in answer ? answer.status : undefined;
        try {
            const release = await updateByTags(fetch, source, current);
            return { ok: true, via: "tags", release, ...(apiStatus === undefined ? {} : { apiStatus }) };
        } catch (caught) {
            return apiStatus === undefined ? { ok: false, error: apiError ?? caught } : { ok: false, status: apiStatus };
        }
    };
}
