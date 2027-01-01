/**
 * Read-only OCI registry client, used for one question: which commit is the
 * image that a deployment would pull right now built from?
 *
 * That question is the whole update check. A commit landing on the release branch
 * is not an update - CI still has to build and publish the image, which takes
 * minutes - so the registry, not git, is what can say an update exists. Reading it
 * needs no credentials: the anonymous pull token flow is handled here.
 *
 * Everything read here is untrusted third-party JSON, so each response is parsed
 * against a schema and anything unexpected fails as "unknown" rather than being
 * trusted.
 */

import { z } from "zod";
import { createHash } from "node:crypto";

/** The published image behind a tag. */
export interface PublishedImage {
    /** Manifest digest of the tag - the identity of what a pull would fetch. */
    readonly digest: string | null;
    /** Commit the image was built from (POLARIS_BUILD_SHA), when it carries one. */
    readonly buildSha: string | null;
    /** When the image was built (ISO 8601), when the config records it. */
    readonly createdAt: string | null;
}

/** A login for a registry that serves nothing without one. */
export interface RegistryAuth {
    readonly username: string;
    readonly password: string;
}

/** What a registry call carries: a pull token, or the login itself for a registry
 *  that takes it as it is. */
interface Pass {
    value: string | null;
    basic?: string;
}

const basicAuth = (login: RegistryAuth): string =>
    `Basic ${Buffer.from(`${login.username}:${login.password}`).toString("base64")}`;

/** What a token is good for: one repository, read by one login. */
function scopeOf(host: string, repository: string, login?: RegistryAuth): string {
    const scope = `${host}/${repository}`;
    if (!login) return scope;
    const who = createHash("sha256").update(JSON.stringify([login.username, login.password]));
    return `${scope}#${who.digest("hex")}`;
}

/** Registry calls sit in a page render, so none of them may hang. */
const TIMEOUT_MS = 6000;

/**
 * Anonymous pull tokens, keyed by the repository they are good for.
 *
 * Every request to a registry that has not been given one is answered with a 401
 * carrying the challenge, so a client with no token pays two round trips for the
 * first call and one for the rest. Holding the token turns that into one round
 * trip for all of them. They are short-lived by design (the registry states the
 * lifetime; five minutes is the usual default), and they carry no privilege
 * beyond pulling a public image, which is what an anonymous client already has.
 *
 * Keyed by `host/repository` - the thing a pull token is scoped to - so a token
 * minted for one image is never offered for another.
 */
const tokens = new Map<string, { value: string; expiresAt: number }>();

function cachedToken(scope: string): string | null {
    const entry = tokens.get(scope);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        tokens.delete(scope);
        return null;
    }
    return entry.value;
}

/** Immutable-by-identity registry reads, keyed by content digest.
 *
 *  An image config is addressed BY the hash of its own bytes, so a digest that
 *  has been read once can never mean anything else and re-fetching it is pure
 *  latency. The whole update check is "did this tag move", and on the common
 *  answer - no - this turns the two calls behind the tag into zero. */
const configs = new Map<string, PublishedImage>();

/** A digest cache with no eviction grows with every release; a deployment sees
 *  few, and this keeps the map from being unbounded on a long-lived process. */
const MAX_CACHED_CONFIGS = 32;

/** Forget every cached token and config. Nothing in the product needs this - a
 *  token expires and a digest cannot go stale - but a test that asserts on the
 *  calls a check makes has to start from a client that has never talked to a
 *  registry, which is the state a fresh process is in. */
export function resetRegistryCache(): void {
    tokens.clear();
    configs.clear();
}

function rememberConfig(digest: string, image: PublishedImage): void {
    if (configs.size >= MAX_CACHED_CONFIGS) {
        const oldest = configs.keys().next().value;
        if (oldest) configs.delete(oldest);
    }
    configs.set(digest, image);
}

/** Manifest media types we can read, most preferred first. */
const ACCEPT = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

/** A manifest list entry, or the single-platform manifest's config reference. */
const manifestSchema = z.object({
    manifests: z
        .array(
            z.object({
                digest: z.string(),
                platform: z
                    .object({ architecture: z.string().optional(), os: z.string().optional() })
                    .optional()
            })
        )
        .optional(),
    config: z.object({ digest: z.string() }).optional()
});

const configSchema = z.object({
    created: z.string().optional(),
    config: z.object({ Env: z.array(z.string()).optional() }).optional()
});

/** The names Docker Hub is written under, none of which serves the registry API
 *  but the last. */
const DOCKER_HUB = new Set(["docker.io", "index.docker.io", "registry-1.docker.io"]);

/** Split "ghcr.io/owner/name" into its registry host and repository path. */
function splitImage(image: string): { host: string; repository: string } {
    const [first, ...rest] = image.split("/");
    // A first segment carrying a dot or a port is a registry host; without one the
    // reference is a Docker Hub short name, which lives under library/.
    const host = first && rest.length > 0 && /[.:]/.test(first) ? first.toLowerCase() : null;
    if (host && !DOCKER_HUB.has(host)) return { host, repository: rest.join("/") };
    const path = host ? rest : [first ?? "", ...rest];
    return { host: "registry-1.docker.io", repository: path.length > 1 ? path.join("/") : `library/${path.join("/")}` };
}

/** One name for every way of writing the same image and tag - "nginx",
 *  "library/nginx" and "docker.io/library/nginx" are one repository. */
export function imageKey(image: string, tag: string): string {
    const { host, repository } = splitImage(image);
    return `${host}/${repository}:${tag}`;
}

/**
 * Parameters of a `Bearer` challenge, so the anonymous pull token is requested
 * for exactly the scope the registry asked for instead of one we guessed.
 */
function parseChallenge(header: string): { realm: string; params: URLSearchParams } | null {
    if (!/^bearer /i.test(header)) return null;
    const params = new URLSearchParams();
    let realm = "";
    for (const part of header.slice(7).matchAll(/(\w+)="([^"]*)"/g)) {
        const [, key, value] = part;
        if (!key) continue;
        if (key === "realm") realm = value ?? "";
        else params.set(key, value ?? "");
    }
    return realm ? { realm, params } : null;
}

const tokenSchema = z.object({
    token: z.string().optional(),
    access_token: z.string().optional(),
    expires_in: z.number().optional()
});

async function pullToken(
    challenge: { realm: string; params: URLSearchParams },
    scope: string,
    login?: RegistryAuth
): Promise<string | null> {
    // A login never leaves here in the clear.
    if (login && !/^https:/i.test(challenge.realm)) return null;
    const response = await fetch(`${challenge.realm}?${challenge.params.toString()}`, {
        headers: {
            accept: "application/json",
            ...(login ? { authorization: basicAuth(login) } : {})
        },
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) return null;
    const parsed = tokenSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    const value = parsed.data.token ?? parsed.data.access_token ?? null;
    if (!value) return null;
    // Retire it early: a token that expires mid-check costs a retry, and the
    // registry's stated lifetime is a ceiling, not a promise about clock skew.
    const lifetime = Math.max(0, (parsed.data.expires_in ?? 300) - 30) * 1000;
    tokens.set(scope, { value, expiresAt: Date.now() + lifetime });
    return value;
}

/**
 * GET (or HEAD) a registry path, acquiring a pull token when challenged: an
 * anonymous one, or the login's where there is one.
 *
 * The token is offered up front when one has already been minted for this
 * repository, because the alternative is a guaranteed 401 on the first call of
 * every check. A challenge that arrives anyway is still honored, and a token
 * the registry rejects is dropped so the retry mints a fresh one - an expired
 * token costs a round trip, never the check.
 */
async function registryGet(
    host: string,
    path: string,
    accept: string,
    token: Pass,
    scope: string,
    method: "GET" | "HEAD" = "GET",
    login?: RegistryAuth
): Promise<Response> {
    const url = `https://${host}${path}`;
    const send = (): Promise<Response> =>
        fetch(url, {
            method,
            headers: {
                accept,
                "user-agent": "polaris-dashboard",
                ...(token.basic
                    ? { authorization: token.basic }
                    : token.value
                      ? { authorization: `Bearer ${token.value}` }
                      : {})
            },
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });

    let response = await send();
    if (response.status !== 401) return response;
    const asked = response.headers.get("www-authenticate") ?? "";
    if (login && !token.basic && /^basic\b/i.test(asked)) {
        token.basic = basicAuth(login);
        return send();
    }
    const challenge = parseChallenge(asked);
    if (!challenge) return response;
    // A token that was sent and refused is stale; one that was never sent leaves
    // whatever is cached alone, since this 401 says nothing about it.
    if (token.value) tokens.delete(scope);
    token.value = await pullToken(challenge, scope, login);
    if (!token.value) return response;
    response = await send();
    return response;
}

/**
 * The manifest digest a tag points at right now, and nothing else - the one call
 * "has this tag moved" needs. Throws when the registry cannot be read, so a check
 * that could not ask is never mistaken for one that found nothing new.
 *
 * Asked with HEAD: Docker Hub counts every manifest GET against the anonymous pull
 * limit of this machine's address, and a check that spends it leaves the next real
 * deploy refused. Only a registry that leaves the digest off a HEAD is asked again
 * in full.
 */
export async function readTagDigest(
    image: string,
    tag: string,
    login?: RegistryAuth
): Promise<string | null> {
    const { host, repository } = splitImage(image);
    const scope = scopeOf(host, repository, login);
    const token: Pass = { value: cachedToken(scope) };
    const path = `/v2/${repository}/manifests/${encodeURIComponent(tag)}`;
    const head = await registryGet(host, path, ACCEPT, token, scope, "HEAD", login);
    if (!head.ok) throw new Error(`the registry answered ${head.status} for ${image}:${tag}`);
    const digest = head.headers.get("docker-content-digest");
    if (digest) return digest;
    const full = await registryGet(host, path, ACCEPT, token, scope, "GET", login);
    if (!full.ok) throw new Error(`the registry answered ${full.status} for ${image}:${tag}`);
    await full.body?.cancel();
    return full.headers.get("docker-content-digest");
}

const tagListSchema = z.object({ tags: z.array(z.string()).nullable() });

/** Tags asked for at a time, and how many times: 20,000 tags is more than any
 *  image Polaris was seen running, and a registry cannot keep it asking for ever. */
const TAG_PAGE = 1000;
const MAX_TAG_PAGES = 20;

/**
 * Every tag an image has. Throws when the registry cannot be read. None of this
 * counts as a pull.
 */
export async function readImageTags(image: string, login?: RegistryAuth): Promise<string[]> {
    const { host, repository } = splitImage(image);
    const scope = scopeOf(host, repository, login);
    const token: Pass = { value: cachedToken(scope) };
    const list = `/v2/${repository}/tags/list`;
    const tags: string[] = [];
    let path: string | null = `${list}?n=${TAG_PAGE}`;
    for (let page = 0; path !== null && page < MAX_TAG_PAGES; page += 1) {
        const answer: Response = await registryGet(host, path, "application/json", token, scope, "GET", login);
        if (!answer.ok) throw new Error(`the registry answered ${answer.status} for the tags of ${image}`);
        tags.push(...(tagListSchema.parse(await answer.json()).tags ?? []));
        path = nextPage(answer.headers.get("link"), list, host);
    }
    return tags;
}

/** The next page a registry names, kept to this same list on this same host. */
function nextPage(link: string | null, list: string, host: string): string | null {
    const target = /<([^>]+)>\s*;[^,]*\brel="?next"?/i.exec(link ?? "")?.[1];
    if (!target) return null;
    try {
        const url = new URL(target, `https://${host}${list}`);
        return url.host === host && url.pathname === list ? `${list}${url.search}` : null;
    } catch {
        return null;
    }
}

/**
 * What the registry currently serves for `image:tag`. Throws when the registry
 * cannot be read or answers something unrecognizable - the caller reports the
 * check as failed rather than guessing that a deployment is current.
 */
export async function readPublishedImage(image: string, tag: string): Promise<PublishedImage> {
    const { host, repository } = splitImage(image);
    const scope = `${host}/${repository}`;
    const token = { value: cachedToken(scope) };

    const head = await registryGet(host, `/v2/${repository}/manifests/${encodeURIComponent(tag)}`, ACCEPT, token, scope);
    if (!head.ok) throw new Error(`the registry answered ${head.status} for ${image}:${tag}`);
    const digest = head.headers.get("docker-content-digest");

    // The tag's digest IS the answer to "has this moved". A digest already read
    // describes bytes that cannot have changed, so the platform manifest and the
    // config blob behind it are not fetched again - which is every call but the
    // one after a release.
    if (digest) {
        const seen = configs.get(digest);
        if (seen) return seen;
    }

    const index = manifestSchema.parse(await head.json());

    // A multi-platform tag points at one manifest per architecture; the dashboard
    // image is amd64, and any single entry with a config is better than failing.
    let config = index.config?.digest ?? null;
    if (!config && index.manifests?.length) {
        const entry =
            index.manifests.find((item) => item.platform?.architecture === "amd64" && item.platform?.os === "linux") ??
            index.manifests[0];
        if (!entry) throw new Error("the registry returned an empty manifest list");
        const platform = await registryGet(host, `/v2/${repository}/manifests/${entry.digest}`, ACCEPT, token, scope);
        if (!platform.ok) throw new Error(`the registry answered ${platform.status} for a platform manifest`);
        config = manifestSchema.parse(await platform.json()).config?.digest ?? null;
    }
    if (!config) throw new Error("the published image carries no config to read");

    // Blob reads redirect to the registry's storage backend; fetch follows that.
    const blob = await registryGet(host, `/v2/${repository}/blobs/${config}`, "application/json", token, scope);
    if (!blob.ok) throw new Error(`the registry answered ${blob.status} for the image config`);
    const parsed = configSchema.parse(await blob.json());
    const stamped = (parsed.config?.Env ?? []).find((entry) => entry.startsWith("POLARIS_BUILD_SHA="));

    const published: PublishedImage = {
        digest,
        buildSha: stamped ? stamped.slice("POLARIS_BUILD_SHA=".length).trim() || null : null,
        createdAt: parsed.created ?? null
    };
    if (digest) rememberConfig(digest, published);
    return published;
}
