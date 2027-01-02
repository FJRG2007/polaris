import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
    releases: new Map<string, Record<string, unknown>>(),
    channels: new Map<string, Record<string, unknown>>(),
    benchmarks: new Map<string, Record<string, unknown>>()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarEngineRelease: {
            findMany: async () => [...store.releases.values()],
            upsert: async ({ where, create }: any) => store.releases.set(where.build, create)
        },
        polarEngineChannel: {
            findUnique: async ({ where }: any) => store.channels.get(where.engineId) ?? null,
            upsert: async ({ where, create, update }: any) => {
                const held = store.channels.get(where.engineId);
                const empty = { build: null, previousBuild: null, badBuilds: [], change: null };
                store.channels.set(
                    where.engineId,
                    held
                        ? { ...held, ...update }
                        : { policy: "auto", changedAt: null, ...empty, ...create }
                );
            }
        },
        polarEngineBenchmark: {
            findMany: async () => [...store.benchmarks.values()],
            upsert: async ({ create }: any) =>
                store.benchmarks.set(`${create.tag}@${create.build}`, create)
        }
    }
}));

import * as la from "@/lib/polar/local-models/llama-args";
import * as engines from "@/lib/polar/local-models/engine-service";
import * as releases from "@/lib/polar/local-models/engine-releases";

const DIGEST = `sha256:${"a".repeat(64)}`;
const DIGESTS = { cpu: DIGEST, cuda: DIGEST, vulkan: DIGEST, rocm: DIGEST };
const shipped = releases.buildNumber(la.LLAMA_BUILD);
const NEW = `b${shipped + 100}`;
const NOW = Date.parse("2030-01-10T00:00:00Z");
const release = (build: string, at = "2030-01-01T00:00:00Z") => ({
    tag_name: build,
    draft: false,
    prerelease: false,
    published_at: at
});

beforeEach(() => {
    store.releases.clear();
    store.channels.clear();
    store.benchmarks.clear();
});

describe("which build a server runs", () => {
    const known = [{ build: NEW, digests: DIGESTS, publishedAt: new Date(0) }];
    const channel = releases.DEFAULT_CHANNEL;

    it("ships a default and takes a newer one only when automatic", () => {
        expect(releases.nextBuild(channel, [])).toBe(la.LLAMA_BUILD);
        expect(releases.nextBuild(channel, known)).toBe(NEW);
        expect(releases.nextBuild({ ...channel, policy: "ask" }, known)).toBe(la.LLAMA_BUILD);
        expect(releases.nextBuild({ ...channel, policy: "pin", build: "b100" }, known)).toBe("b100");
    });

    it("skips a build found broken here", () => {
        expect(releases.nextBuild({ ...channel, badBuilds: [NEW] }, known)).toBe(la.LLAMA_BUILD);
    });

    it("pins a newer image to its digest and never pulls one without", () => {
        const image = releases.engineImage("cuda", NEW, known);
        expect(image).toBe(`${la.LLAMA_IMAGE_REPO}:server-cuda-${NEW}@${DIGEST}`);
        expect(releases.buildOfImage(image)).toBe(NEW);
        expect(la.variantOfImage(image)).toBe("cuda");
        expect(releases.engineImage("cpu", "b999999", known)).toBe(la.llamaImage("cpu"));
    });

    it("leaves a release younger than a day alone", () => {
        const young = new Date(NOW - 60_000).toISOString();
        expect(releases.readReleaseList([release(NEW, young)], NOW)).toEqual([]);
        expect(releases.readReleaseList("nonsense", NOW)).toEqual([]);
    });
});

describe("the daily check", () => {
    const registry = (missing: string) =>
        vi.fn(async (url: string) => {
            if (url.includes("api.github.com"))
                return Response.json([release(`b${shipped + 200}`), release(NEW)]);
            if (url.includes("/token")) return Response.json({ token: "anonymous" });
            if (url.endsWith(missing)) return new Response(null, { status: 404 });
            return new Response(null, { headers: { "docker-content-digest": DIGEST } });
        }) as unknown as typeof fetch;

    it("takes the newest build with every image published", async () => {
        const found = await engines.checkEngineReleases(registry(`cuda-b${shipped + 200}`), NOW);
        expect(found).toEqual({ found: NEW });
        expect((await engines.knownReleases()).map((entry) => entry.build)).toEqual([NEW]);
    });
});

describe("a new build's first load", () => {
    const answering = (speed: number) =>
        (async () =>
            Response.json({
                timings: { predicted_per_second: speed, prompt_ms: 300 }
            })) as unknown as typeof fetch;
    const verify = (ready: boolean[], fetcher = answering(50)) => {
        const restarted: string[] = [];
        const outcome = engines.verifyBuild({
            engineId: "e",
            tag: "m",
            build: NEW,
            fallback: la.LLAMA_BUILD,
            ready: async () => ready.shift() ?? false,
            fetcher,
            restart: async (build) => void restarted.push(build)
        });
        return outcome.then((result) => ({ result, restarted }));
    };

    it("is kept when it loads and answers", async () => {
        expect((await verify([true])).result).toBe("kept");
        expect((await engines.channelOf("e")).build).toBe(NEW);
    });

    it("goes back when only the previous build loads the model", async () => {
        const { result, restarted } = await verify([false, true]);
        expect(result).toBe("rolled_back");
        expect(restarted).toEqual([la.LLAMA_BUILD]);
        expect((await engines.channelOf("e")).badBuilds).toEqual([NEW]);
    });

    it("is not blamed when the previous build fails too", async () => {
        expect((await verify([false, false])).result).toBe("unclear");
        expect((await engines.channelOf("e")).badBuilds).toEqual([]);
    });

    it("is dropped without a restart when much slower", async () => {
        store.benchmarks.set("m", { tag: "m", build: la.LLAMA_BUILD, tokensPerSecond: 100 });
        const { result, restarted } = await verify([true], answering(20));
        expect(result).toBe("rolled_back");
        expect(restarted).toEqual([]);
    });
});
