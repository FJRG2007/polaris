/**
 * Keeping Ollama current on the deployment's model servers, on the same channel
 * llama.cpp has (`engine-service.ts`): releases a day old, pinned to the digest
 * the registry gives, Automatic / Ask / Keep per server, a check after the
 * change and back to the old image when it fails.
 *
 * Changing the image restarts the model server, so it is done by itself only
 * while no model is loaded. Server-only, apart from the pure helpers.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as engines from "./engine-service";
import * as releases from "./engine-releases";
import { engineFetch } from "@/lib/polar/server-models/transport";
import type { EngineRow } from "@/lib/polar/server-models/service";

const RELEASES_URL = "https://api.github.com/repos/ollama/ollama/releases?per_page=10";
const TOKEN_URL =
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository:ollama/ollama:pull";
const MANIFEST_URL = "https://registry-1.docker.io/v2/ollama/ollama/manifests/";
const MANIFEST_TYPES =
    "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";
const FETCH_TIMEOUT_MS = 15_000;
const SPEED_TIMEOUT_MS = 3 * 60_000;
const UP_WAIT_MS = 2 * 60_000;
const RUNTIME = "ollama";

const listSchema = z.array(
    z.object({
        tag_name: z.string(),
        draft: z.boolean(),
        prerelease: z.boolean(),
        published_at: z.string().nullable()
    })
);
const VERSION = /^\d+\.\d+\.\d+$/;

export function compareVersions(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let at = 0; at < 3; at++) {
        const difference = (left[at] ?? 0) - (right[at] ?? 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

/** The newest release old enough to take, or null. Pure. */
export function newestOllama(body: unknown, now: number): { version: string; publishedAt: Date } | null {
    const parsed = listSchema.safeParse(body);
    if (!parsed.success) return null;
    const usable = parsed.data.flatMap((release) => {
        const version = release.tag_name.replace(/^v/, "");
        if (release.draft || release.prerelease || !release.published_at) return [];
        const publishedAt = new Date(release.published_at);
        return VERSION.test(version) && now - publishedAt.getTime() >= releases.SOAK_MS
            ? [{ version, publishedAt }]
            : [];
    });
    return usable.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/** The version an image reference names. Pure. */
export function versionOfImage(image: string): string | null {
    return /^ollama\/ollama:(\d+\.\d+\.\d+)(?:@sha256:[0-9a-f]{64})?$/.exec(image)?.[1] ?? null;
}

interface ReleaseRow {
    build: string;
    digests: unknown;
    publishedAt: Date;
}
const db = () =>
    prisma as unknown as {
        polarEngineRelease: {
            findMany(args: object): Promise<ReleaseRow[]>;
            upsert(args: object): Promise<unknown>;
        };
    };
const storedSchema = z.object({ image: z.string().regex(/^sha256:[0-9a-f]{64}$/) });

export async function knownOllama(): Promise<{ version: string; digest: string }[]> {
    const rows = await db().polarEngineRelease.findMany({
        where: { build: { startsWith: `${RUNTIME}-` } },
        orderBy: { publishedAt: "desc" },
        take: 10
    });
    return rows
        .flatMap((row) => {
            const stored = storedSchema.safeParse(row.digests);
            const version = row.build.slice(RUNTIME.length + 1);
            return stored.success && VERSION.test(version)
                ? [{ version, digest: stored.data.image }]
                : [];
        })
        .sort((a, b) => compareVersions(b.version, a.version));
}

/** Ask for the newest Ollama whose image is published, and remember it with its digest. */
export async function checkOllamaRelease(fetcher: typeof fetch = fetch, now = Date.now()) {
    const listed = await fetcher(RELEASES_URL, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "polaris" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!listed.ok) throw new Error(`release list answered ${listed.status}`);
    const newest = newestOllama(await listed.json(), now);
    if (!newest) return;
    const answer = await fetcher(TOKEN_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const body = (answer.ok ? await answer.json() : null) as { token?: unknown } | null;
    if (typeof body?.token !== "string") throw new Error("the registry gave no token");
    const manifest = await fetcher(`${MANIFEST_URL}${newest.version}`, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${body.token}`, Accept: MANIFEST_TYPES },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    const stored = storedSchema.safeParse({
        image: manifest.ok ? manifest.headers.get("docker-content-digest") : null
    });
    // No digest, no update.
    if (!stored.success) return;
    const data = { digests: stored.data, publishedAt: newest.publishedAt, checkedAt: new Date(now) };
    await db().polarEngineRelease.upsert({
        where: { build: `${RUNTIME}-${newest.version}` },
        create: { build: `${RUNTIME}-${newest.version}`, ...data },
        update: data
    });
}

async function imageOf(engine: EngineRow): Promise<{ applicationId: string; image: string } | null> {
    const install = await prisma.installedApp.findUnique({
        where: { id: engine.id },
        select: { applicationId: true }
    });
    if (!install?.applicationId) return null;
    const app = await prisma.application.findUnique({
        where: { id: install.applicationId },
        select: { sourceConfig: true }
    });
    const source = z
        .object({ imageRef: z.string() })
        .safeParse(JSON.parse(app?.sourceConfig ?? "{}"));
    return source.success ? { applicationId: install.applicationId, image: source.data.imageRef } : null;
}

export interface OllamaStatus {
    readonly current: string;
    readonly newest: string | null;
    readonly policy: releases.EnginePolicy;
    readonly change: string | null;
    readonly changedAt: Date | null;
}

/** Null when the server runs an image of its owner's own choosing. */
export async function ollamaStatus(engine: EngineRow): Promise<OllamaStatus | null> {
    const running = await imageOf(engine);
    const current = running ? versionOfImage(running.image) : null;
    if (!current) return null;
    const [channel, known] = await Promise.all([
        engines.channelOf(engine.id, RUNTIME),
        knownOllama()
    ]);
    const newest = known.find((entry) => !channel.badBuilds.includes(entry.version));
    return {
        current,
        newest: newest && compareVersions(newest.version, current) > 0 ? newest.version : null,
        policy: channel.policy,
        change: channel.change,
        changedAt: channel.changedAt
    };
}

export async function setOllamaPolicy(engineId: string, policy: releases.EnginePolicy) {
    await engines.saveChannel(engineId, { policy }, RUNTIME);
}

/** What the change needs of the server, so the decision is tested without one. */
export interface UpdatePorts {
    /** Deploy the model server with this image; false when it did not come up. */
    deploy(image: string): Promise<boolean>;
    /** The version it answers with, waiting for it to come up; null when it never does. */
    version(): Promise<string | null>;
    /** Tokens per second of one short answer; null when no model is installed or it failed. */
    speed(): Promise<number | null>;
}

/** Move to `target`, and back to `previous` when it does not answer, or is much slower. */
export async function changeImage(
    ports: UpdatePorts,
    previous: string,
    target: { image: string; version: string }
): Promise<"updated" | "rolled_back"> {
    const before = await ports.speed();
    const up = await ports.deploy(target.image);
    const version = up ? await ports.version() : null;
    if (version === target.version) {
        const after = before === null ? null : await ports.speed();
        if (before === null || (after !== null && !releases.isSlower(before, after))) return "updated";
    }
    await ports.deploy(previous);
    return "rolled_back";
}

async function read(engine: EngineRow, path: string, init?: RequestInit): Promise<unknown> {
    const response = await engineFetch(engine.id)(`http://engine${path}`, {
        signal: AbortSignal.timeout(SPEED_TIMEOUT_MS),
        ...init
    }).catch(() => null);
    return response?.ok ? response.json().catch(() => null) : null;
}

function portsFor(engine: EngineRow, applicationId: string, actorId: string): UpdatePorts {
    return {
        async deploy(image) {
            const { deployAndWait } = await import("@/lib/deploy-service");
            const app = await prisma.application.findUnique({
                where: { id: applicationId },
                select: { sourceConfig: true }
            });
            if (!app) return false;
            const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
            await prisma.application.update({
                where: { id: applicationId },
                data: { sourceConfig: JSON.stringify({ ...source, imageRef: image }) }
            });
            return (await deployAndWait(applicationId, engine.ownerId, actorId)) === null;
        },
        async version() {
            for (let waited = 0; waited < UP_WAIT_MS; waited += 3000) {
                const body = (await read(engine, "/api/version")) as { version?: unknown } | null;
                if (typeof body?.version === "string") return body.version;
                await new Promise((resolve) => setTimeout(resolve, 3000));
            }
            return null;
        },
        async speed() {
            const tags = (await read(engine, "/api/tags")) as {
                models?: { name?: string; size?: number }[];
            } | null;
            // The smallest model: the quickest to load for one measurement.
            const model = [...(tags?.models ?? [])].sort((a, b) => (a.size ?? 0) - (b.size ?? 0))[0];
            if (!model?.name) return null;
            const answer = (await read(engine, "/api/generate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    model: model.name,
                    prompt: "Write a short description of how a lighthouse works.",
                    stream: false,
                    options: { num_predict: 64 }
                })
            })) as { eval_count?: number; eval_duration?: number } | null;
            return answer?.eval_count && answer.eval_duration
                ? answer.eval_count / (answer.eval_duration / 1e9)
                : null;
        }
    };
}

const running = new Set<string>();

/** Update one server's Ollama now. False when there is nothing newer, or one is under way. */
export async function updateOllama(engine: EngineRow, actorId: string): Promise<boolean> {
    if (running.has(engine.id)) return false;
    running.add(engine.id);
    try {
        const [status, now] = await Promise.all([ollamaStatus(engine), imageOf(engine)]);
        const digest = (await knownOllama()).find((entry) => entry.version === status?.newest);
        if (!status?.newest || !digest || !now) return false;
        const outcome = await changeImage(portsFor(engine, now.applicationId, actorId), now.image, {
            version: digest.version,
            image: `ollama/ollama:${digest.version}@${digest.digest}`
        });
        const channel = await engines.channelOf(engine.id, RUNTIME);
        await engines.saveChannel(
            engine.id,
            {
                change: outcome,
                changedAt: new Date(),
                ...(outcome === "rolled_back"
                    ? { badBuilds: [...channel.badBuilds, digest.version].slice(-20) }
                    : { build: digest.version })
            },
            RUNTIME
        );
        return outcome === "updated";
    } finally {
        running.delete(engine.id);
    }
}

/** The daily pass: servers set to automatic, running, with nothing loaded. */
export async function autoUpdateOllama(): Promise<void> {
    await checkOllamaRelease();
    const { listEngines } = await import("@/lib/polar/server-models/service");
    for (const engine of await listEngines()) {
        if (engine.status !== "running") continue;
        const status = await ollamaStatus(engine);
        if (status?.policy !== "auto" || !status.newest) continue;
        // A restart would cut a download under way.
        const { downloadsOn } = await import("./downloads");
        if ((await downloadsOn(engine.id)).some((d) => d.phase === "downloading" || d.phase === "queued"))
            continue;
        const loaded = (await read(engine, "/api/ps")) as { models?: unknown[] } | null;
        if (!loaded?.models || loaded.models.length > 0) continue;
        await updateOllama(engine, engine.ownerId).catch((error) =>
            console.warn("polar: could not update a model server's Ollama", error)
        );
    }
}
