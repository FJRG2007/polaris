/**
 * The newest release newer than the one running, however GitHub can be asked.
 *
 * The API is asked first. It allows sixty unauthenticated asks an hour per
 * public address, shared with everything behind it, so an app could be refused
 * all day and never hear of a release
 * (docs/bugs/desktop-and-clients/BUG-0474-desktop-update-check-api-quota.md).
 * When it does not answer, two things with no such quota do: the repository's
 * git endpoint names every `desktop-v` tag, and a release is published once its
 * `SHA256SUMS` downloads, which also names its files. `releases/latest` and
 * `releases.atom` are no use: the repository releases other products, and the
 * feed holds only the last ten of all of them.
 *
 * Free of Electron so the tests can run it.
 */

import { SETUP_EXE } from "./setup-install";
import { CHECKSUMS, compareVersions, newerRelease, parseChecksums, parseVersion, TAG_PREFIX, type Asset, type Release } from "./releases";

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

/** Git protocol v2 `ls-refs`, asking for this app's tags only. */
export const TAGS_REQUEST = `${packet("command=ls-refs\n")}0001${packet(`ref-prefix refs/tags/${TAG_PREFIX}\n`)}0000`;

/** The versions newer than `current` that the answer names, newest first. */
export function newerVersions(refs: string, current: string): string[] {
    const running = parseVersion(current);
    if (!running) return [];
    const found = [...refs.matchAll(new RegExp(` refs/tags/${TAG_PREFIX}(\\d+\\.\\d+\\.\\d+)\\s`, "g"))].flatMap((match) => {
        const text = match[1] ?? "";
        const version = parseVersion(text);
        return version && compareVersions(version, running) > 0 ? [{ text, version }] : [];
    });
    return found.sort((a, b) => compareVersions(b.version, a.version)).map((one) => one.text);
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

/** The files with the size of those the update downloads itself and checks
 *  against it (`appimage.ts`). */
async function sized(fetch: Fetch, folder: string, names: readonly string[]): Promise<Asset[]> {
    return Promise.all(
        names.map(async (name) => {
            if (name !== SETUP_EXE && !name.endsWith(".AppImage")) return { name, size: 0 };
            const response = await fetch(`${folder}/${encodeURIComponent(name)}`, { method: "HEAD", signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!response.ok) throw new Refused(response.status);
            const size = Number(response.headers.get("content-length"));
            if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`No size for ${name}`);
            return { name, size };
        })
    );
}

async function fromTags(fetch: Fetch, source: Source, current: string): Promise<Release | null> {
    const refs = await text(
        await fetch(source.git, {
            method: "POST",
            headers: {
                "git-protocol": "version=2",
                "content-type": "application/x-git-upload-pack-request",
                accept: "application/x-git-upload-pack-result"
            },
            body: TAGS_REQUEST,
            signal: AbortSignal.timeout(TIMEOUT_MS)
        })
    );
    // Every answer ends in a flush packet; a page that is not one is not "no tags".
    if (!refs.endsWith("0000")) throw new Error("The list of tags is not one");
    for (const version of newerVersions(refs, current).slice(0, MAX_CANDIDATES)) {
        const tag = `${TAG_PREFIX}${version}`;
        const folder = source.download(tag);
        const sums = await fetch(`${folder}/${CHECKSUMS}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        // Tagged but not released (yet).
        if (sums.status === 404) continue;
        const names = [...parseChecksums(await text(sums)).keys()];
        return { version, tag, assets: await sized(fetch, folder, names) };
    }
    return null;
}

/** A lookup that remembers a refusal, so a spent quota is not asked again
 *  before GitHub says it may be. */
export function releaseLookup(source: Source, fetch: Fetch, now: () => number = Date.now): (current: string) => Promise<Lookup> {
    let blocked: { readonly until: number; readonly status: number; } | null = null;
    return async (current) => {
        let apiStatus = blocked && now() < blocked.until ? blocked.status : undefined;
        let apiError: unknown;
        if (apiStatus === undefined) {
            try {
                const response = await fetch(source.api, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
                if (response.ok) return { ok: true, via: "api", release: newerRelease(await response.json(), current) };
                apiStatus = response.status;
                const until = apiRetryAt(response.status, response.headers, now());
                blocked = until === null ? null : { until, status: response.status };
            } catch (caught) {
                apiError = caught;
            }
        }
        try {
            const release = await fromTags(fetch, source, current);
            return { ok: true, via: "tags", release, ...(apiStatus === undefined ? {} : { apiStatus }) };
        } catch (caught) {
            return apiStatus === undefined ? { ok: false, error: apiError ?? caught } : { ok: false, status: apiStatus };
        }
    };
}
