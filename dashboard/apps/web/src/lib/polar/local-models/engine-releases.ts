/**
 * The pure half of keeping llama.cpp current: what a release looks like, which
 * build a model server runs next, the image it is pinned to, and when a new
 * build is judged worse than the one before it.
 */

import { z } from "zod";
import * as la from "./llama-args";

export const ENGINE_POLICIES = ["auto", "ask", "pin"] as const;
export type EnginePolicy = (typeof ENGINE_POLICIES)[number];

export const ENGINE_VARIANTS: readonly la.LlamaVariant[] = ["cpu", "cuda", "vulkan", "rocm"];

/** A release this young is left for the next check: a broken build is usually withdrawn within a day. */
export const SOAK_MS = 24 * 60 * 60_000;
/** A new build slower than this share of the last one, on the same model, is not kept. */
export const SLOWER_THAN = 0.6;

const BUILD = /^b\d{3,7}$/;
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const digestsSchema = z.object({ cpu: digest, cuda: digest, vulkan: digest, rocm: digest });
export type Digests = z.infer<typeof digestsSchema>;

/** The release's files with the SHA-256 GitHub lists, by name. */
export const assetsSchema = z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/));
export type Assets = z.infer<typeof assetsSchema>;

export interface EngineRelease {
    readonly assets?: Assets;
    readonly build: string;
    readonly digests: Digests;
    readonly publishedAt: Date;
}

export interface EngineChannel {
    readonly policy: EnginePolicy;
    /** The last build that loaded a model here; null before any newer one did. */
    readonly build: string | null;
    readonly previousBuild: string | null;
    readonly badBuilds: readonly string[];
    readonly change: string | null;
    readonly changedAt: Date | null;
}

export const DEFAULT_CHANNEL: EngineChannel = {
    policy: "auto",
    build: null,
    previousBuild: null,
    badBuilds: [],
    change: null,
    changedAt: null
};

export const buildNumber = (build: string): number =>
    BUILD.test(build) ? Number(build.slice(1)) : 0;

/** The newer of two builds. */
export const newerBuild = (a: string, b: string): string =>
    buildNumber(a) >= buildNumber(b) ? a : b;

const releaseListSchema = z.array(
    z.object({
        tag_name: z.string(),
        draft: z.boolean(),
        prerelease: z.boolean(),
        published_at: z.string().nullable(),
        assets: z
            .array(z.object({ name: z.string(), digest: z.string().nullable().optional() }))
            .optional()
    })
);

function assetsOf(list: readonly { name: string; digest?: string | null }[] = []): Assets {
    return Object.fromEntries(
        list.flatMap((asset) => {
            const found = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "");
            return found ? [[asset.name, found[1]!]] : [];
        })
    );
}

/** The builds GitHub's release list names that are old enough to take, newest first. */
export function readReleaseList(
    body: unknown,
    now: number
): { build: string; publishedAt: Date; assets: Assets }[] {
    const parsed = releaseListSchema.safeParse(body);
    if (!parsed.success) return [];
    return parsed.data
        .flatMap((release) => {
            if (release.draft || release.prerelease) return [];
            if (!BUILD.test(release.tag_name) || !release.published_at) return [];
            const publishedAt = new Date(release.published_at);
            return now - publishedAt.getTime() >= SOAK_MS
                ? [{ build: release.tag_name, publishedAt, assets: assetsOf(release.assets) }]
                : [];
        })
        .sort((a, b) => buildNumber(b.build) - buildNumber(a.build));
}

/** The build a server falls back to: the last one that worked here, never older than this Polaris ships. */
export function settledBuild(channel: EngineChannel): string {
    if (channel.policy !== "auto") return channel.build ?? la.LLAMA_BUILD;
    return channel.build ? newerBuild(channel.build, la.LLAMA_BUILD) : la.LLAMA_BUILD;
}

/** The newest checked build this server has not found broken, when it is newer than its own. */
export function offeredBuild(
    channel: EngineChannel,
    releases: readonly EngineRelease[]
): string | null {
    const newest = releases
        .filter((release) => !channel.badBuilds.includes(release.build))
        .reduce<string | null>(
            (best, release) => (best ? newerBuild(best, release.build) : release.build),
            null
        );
    return newest && buildNumber(newest) > buildNumber(settledBuild(channel)) ? newest : null;
}

/** The build the next model loaded on this server starts with. */
export function nextBuild(channel: EngineChannel, releases: readonly EngineRelease[]): string {
    const offered = channel.policy === "auto" ? offeredBuild(channel, releases) : null;
    return offered ?? settledBuild(channel);
}

/** One variant of a build: the shipped one by its tag, any other pinned to the digest the registry gave. */
export function engineImage(
    variant: la.LlamaVariant,
    build: string,
    releases: readonly EngineRelease[]
): string {
    const base = la.llamaImage(variant);
    if (build === la.LLAMA_BUILD) return base;
    const pinned = releases.find((release) => release.build === build)?.digests[variant];
    // A build with no checked digest is never pulled.
    return pinned ? `${base.slice(0, -la.LLAMA_BUILD.length)}${build}@${pinned}` : base;
}

export function buildOfImage(image: string): string {
    return /-(b\d+)(?:@sha256:[0-9a-f]+)?$/.exec(image)?.[1] ?? la.LLAMA_BUILD;
}

export const isSlower = (before: number | null | undefined, after: number): boolean =>
    typeof before === "number" && before > 0 && after < before * SLOWER_THAN;

/** llama-server's `/completion` answer carries `timings` (tools/server/README.md). */
const timingsSchema = z.object({
    timings: z.object({
        predicted_per_second: z.number().positive().finite(),
        prompt_ms: z.number().nonnegative().finite()
    })
});

export function readTimings(body: unknown): { tokensPerSecond: number; ttftMs: number } | null {
    const parsed = timingsSchema.safeParse(body);
    if (!parsed.success) return null;
    const { predicted_per_second: speed, prompt_ms: prompt } = parsed.data.timings;
    return { tokensPerSecond: Math.round(speed * 10) / 10, ttftMs: Math.round(prompt) };
}
