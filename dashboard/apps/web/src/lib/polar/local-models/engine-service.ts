/**
 * Keeping llama.cpp current on the deployment's model servers: the daily check of
 * the official releases, the build each server runs, the measurement a model is
 * judged by, and going back when a new build fails.
 *
 * Only two sources are asked: GitHub's release list of ggml-org/llama.cpp, and
 * ghcr.io for the digest of each image of a build. A build missing any image is
 * not offered. Server-only.
 */

import * as la from "./llama-args";
import { prisma } from "@polaris/db";
import * as releases from "./engine-releases";

const RELEASES_URL = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30";
const TOKEN_URL = "https://ghcr.io/token?scope=repository:ggml-org/llama.cpp:pull";
const MANIFEST_URL = "https://ghcr.io/v2/ggml-org/llama.cpp/manifests/";
const MANIFEST_TYPES =
    "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";
const FETCH_TIMEOUT_MS = 15_000;
/** Builds tried for complete images, newest first: images trail a release by a while. */
const CANDIDATES = 4;
const KEPT = 20;

interface ReleaseRow {
    build: string;
    digests: unknown;
    assets?: unknown;
    publishedAt: Date;
}
interface ChannelRow {
    policy: string;
    build: string | null;
    previousBuild: string | null;
    badBuilds: string[];
    change: string | null;
    changedAt: Date | null;
}
export interface Benchmark {
    tag: string;
    build: string;
    tokensPerSecond: number;
    ttftMs: number;
    measuredAt: Date;
    memoryBytes?: number | null;
}

/** The three tables of this migration, typed here until the client is generated. */
interface EngineDb {
    polarEngineRelease: {
        findMany(args: object): Promise<ReleaseRow[]>;
        upsert(args: object): Promise<unknown>;
    };
    polarEngineChannel: {
        findUnique(args: object): Promise<ChannelRow | null>;
        upsert(args: object): Promise<unknown>;
    };
    polarEngineBenchmark: {
        findMany(args: object): Promise<Benchmark[]>;
        upsert(args: object): Promise<unknown>;
    };
}
const db = () => prisma as unknown as EngineDb;

export async function knownReleases(): Promise<releases.EngineRelease[]> {
    const rows = await db().polarEngineRelease.findMany({
        // llama.cpp builds only: Ollama's releases share the table.
        where: { build: { startsWith: "b" } },
        orderBy: { publishedAt: "desc" },
        take: KEPT
    });
    return rows.flatMap((row) => {
        const digests = releases.digestsSchema.safeParse(row.digests);
        if (!digests.success) return [];
        const assets = releases.assetsSchema.safeParse(row.assets ?? {});
        return [
            {
                build: row.build,
                digests: digests.data,
                publishedAt: row.publishedAt,
                assets: assets.success ? assets.data : {}
            }
        ];
    });
}

async function digestsOf(
    build: string,
    token: string,
    fetcher: typeof fetch
): Promise<releases.Digests | null> {
    const found: Record<string, string> = {};
    for (const variant of releases.ENGINE_VARIANTS) {
        const image = la.llamaImage(variant);
        const tag = image.slice(la.LLAMA_IMAGE_REPO.length + 1, -la.LLAMA_BUILD.length) + build;
        const response = await fetcher(`${MANIFEST_URL}${tag}`, {
            method: "HEAD",
            headers: { Authorization: `Bearer ${token}`, Accept: MANIFEST_TYPES },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });
        const digest = response.ok ? response.headers.get("docker-content-digest") : null;
        if (!digest) return null;
        found[variant] = digest;
    }
    const parsed = releases.digestsSchema.safeParse(found);
    return parsed.success ? parsed.data : null;
}

/** Ask for the newest build whose images are all published, and remember it. */
export async function checkEngineReleases(
    fetcher: typeof fetch = fetch,
    now = Date.now()
): Promise<{ found: string | null }> {
    const listed = await fetcher(RELEASES_URL, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "polaris" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!listed.ok) throw new Error(`release list answered ${listed.status}`);
    const candidates = releases.readReleaseList(await listed.json(), now);
    const known = new Set((await knownReleases()).map((release) => release.build));
    let token: string | null = null;
    for (const candidate of candidates.slice(0, CANDIDATES)) {
        if (releases.buildNumber(candidate.build) <= releases.buildNumber(la.LLAMA_BUILD)) break;
        if (known.has(candidate.build)) return { found: candidate.build };
        if (!token) {
            const answer = await fetcher(TOKEN_URL, {
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
            });
            const body = (answer.ok ? await answer.json() : null) as { token?: unknown } | null;
            if (typeof body?.token !== "string") throw new Error("the registry gave no token");
            token = body.token;
        }
        const digests = await digestsOf(candidate.build, token, fetcher);
        if (!digests) continue;
        const data = {
            digests,
            assets: candidate.assets,
            publishedAt: candidate.publishedAt,
            checkedAt: new Date(now)
        };
        await db().polarEngineRelease.upsert({
            where: { build: candidate.build },
            create: { build: candidate.build, ...data },
            update: data
        });
        return { found: candidate.build };
    }
    return { found: null };
}

/** A server has one channel per engine; a computer's llama.cpp is under its own id. */
const keyOf = (engineId: string, runtime: string) => ({
    engineId_runtime: { engineId, runtime }
});

export async function channelOf(
    engineId: string,
    runtime = "llamacpp"
): Promise<releases.EngineChannel> {
    const row = await db().polarEngineChannel.findUnique({
        where: keyOf(engineId, runtime)
    });
    if (!row) return releases.DEFAULT_CHANNEL;
    const policy = releases.ENGINE_POLICIES.find((entry) => entry === row.policy) ?? "auto";
    return { ...row, policy };
}

export async function saveChannel(
    engineId: string,
    data: Partial<releases.EngineChannel>,
    runtime = "llamacpp"
): Promise<void> {
    const write = { ...data, ...(data.badBuilds ? { badBuilds: [...data.badBuilds] } : {}) };
    await db().polarEngineChannel.upsert({
        where: keyOf(engineId, runtime),
        create: { engineId, runtime, ...write },
        update: write
    });
}

/** Change how a server updates. Leaving "automatic" keeps it on the build it runs now. */
export async function setPolicy(engineId: string, policy: releases.EnginePolicy): Promise<void> {
    const channel = await channelOf(engineId);
    await saveChannel(engineId, {
        policy,
        build: policy === "auto" ? channel.build : releases.settledBuild(channel)
    });
}

async function moveTo(engineId: string, channel: releases.EngineChannel, build: string): Promise<void> {
    await saveChannel(engineId, {
        build,
        previousBuild: releases.settledBuild(channel),
        change: "updated",
        changedAt: new Date()
    });
}

/** "Update": the offered build becomes this server's, used from the next load. */
export async function applyOffered(engineId: string): Promise<boolean> {
    const channel = await channelOf(engineId);
    const offered = releases.offeredBuild(channel, await knownReleases());
    if (!offered) return false;
    await moveTo(engineId, channel, offered);
    return true;
}

export async function recordWorked(engineId: string, build: string): Promise<void> {
    const channel = await channelOf(engineId);
    const settled = releases.settledBuild(channel);
    if (channel.policy !== "auto") return;
    if (releases.buildNumber(build) <= releases.buildNumber(settled)) return;
    await moveTo(engineId, channel, build);
}

/** A build that failed here is not offered again, and the server goes back. */
export async function recordBroken(
    engineId: string,
    build: string,
    fallback: string
): Promise<void> {
    const channel = await channelOf(engineId);
    await saveChannel(engineId, {
        build: fallback,
        badBuilds: [...new Set([...channel.badBuilds, build])].slice(-KEPT),
        change: "rolled_back",
        changedAt: new Date()
    });
}

export async function benchmarksOf(engineId: string): Promise<Benchmark[]> {
    return db().polarEngineBenchmark.findMany({
        where: { engineId },
        orderBy: { measuredAt: "desc" },
        take: 100
    });
}

const BENCHMARK_TOKENS = 128;
const BENCHMARK_PROMPT = "Write a short description of how a lighthouse works.";
const BENCHMARK_TIMEOUT_MS = 3 * 60_000;

/** One fixed request to a ready runner, timed by llama-server itself, and kept. */
export async function measure(
    engineId: string,
    tag: string,
    build: string,
    fetcher: typeof fetch,
    memoryBytes?: number
): Promise<Benchmark | null> {
    const response = await fetcher("http://runner/completion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            prompt: BENCHMARK_PROMPT,
            n_predict: BENCHMARK_TOKENS,
            cache_prompt: false
        }),
        signal: AbortSignal.timeout(BENCHMARK_TIMEOUT_MS)
    }).catch(() => null);
    const timings = response?.ok
        ? releases.readTimings(await response.json().catch(() => null))
        : null;
    if (!timings) return null;
    const row = {
        tag,
        build,
        ...timings,
        ...(memoryBytes ? { memoryBytes } : {}),
        measuredAt: new Date()
    };
    await db().polarEngineBenchmark.upsert({
        where: { engineId_tag_build: { engineId, tag, build } },
        create: { engineId, ...row },
        update: row
    });
    return row;
}

export interface VerifyInput {
    readonly engineId: string;
    readonly tag: string;
    /** The build just started, and the one to go back to. */
    readonly build: string;
    readonly fallback: string;
    /** Waits for the runner to load: whether it is ready. */
    readonly ready: () => Promise<boolean>;
    readonly fetcher: typeof fetch;
    /** Starts the same model again on `build`. */
    readonly restart: (build: string) => Promise<void>;
}

/**
 * The check a newer build passes when it loads a model. It did not load: the
 * model is started on the previous build, and only when that one does load is
 * the new one blamed. It loaded but cannot answer, or is much slower: it is not
 * used again, and the model keeps answering until it is next loaded.
 */
export async function verifyBuild(input: VerifyInput): Promise<"kept" | "rolled_back" | "unclear"> {
    const { engineId, tag, build, fallback } = input;
    if (!(await input.ready())) {
        await input.restart(fallback);
        if (!(await input.ready())) return "unclear";
        await recordBroken(engineId, build, fallback);
        return "rolled_back";
    }
    const before = (await benchmarksOf(engineId)).find(
        (entry) => entry.tag === tag && entry.build === fallback
    );
    const after = await measure(engineId, tag, build, input.fetcher);
    if (!after || releases.isSlower(before?.tokensPerSecond, after.tokensPerSecond)) {
        await recordBroken(engineId, build, fallback);
        return "rolled_back";
    }
    await recordWorked(engineId, build);
    return "kept";
}
