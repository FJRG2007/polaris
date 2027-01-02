import { describe, expect, it, vi } from "vitest";
import * as core from "@polaris/core";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const offers = await import("@/lib/polar/local-models/computer-offer");
const ollama = await import("@/lib/polar/local-models/ollama-updates");
const releases = await import("@/lib/polar/local-models/engine-releases");
const { routeFor } = await import("@/lib/polar/compat/route-model");
const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
const local = await import("@/lib/polar/local-models/catalogue");
const { localEngineOf } = await import("@/lib/computers/computer-service");

const HASH = "c".repeat(64);
const release = (build: string, names: string[]) => ({
    build,
    digests: { cpu: "", cuda: "", vulkan: "", rocm: "" },
    publishedAt: new Date(0),
    assets: Object.fromEntries(names.map((name) => [name, HASH]))
});

describe("the llama.cpp offered to a computer", () => {
    const listed = release("b100", [
        "llama-b100-bin-win-cuda-13.5-x64.zip",
        "llama-b100-bin-win-cpu-x64.zip"
    ]);

    it("lists only the ways whose files all have a checksum", () => {
        const offer = offers.offerOf(listed, "win32", "x64", ["nvidia"]);
        // CUDA's libraries are missing from this list, so CUDA is not offered.
        expect(offer!.variants.map((variant) => variant.device)).toEqual(["cpu"]);
        expect(core.llamaOfferSchema.safeParse(offer).success).toBe(true);
        expect(offers.offerOf(listed, "darwin", "x64", [])).toBeNull();
    });

    it("follows automatic, ask and keep, and never offers a build the computer undid", () => {
        const known = [release("b100", ["a"]), release("b101", ["a"])];
        const running = { build: "b100", bad: [] as string[] };
        const wanted = (policy: "auto" | "ask" | "pin", bad: string[] = []) =>
            offers.wantedBuild({ policy, build: null }, known, { ...running, bad })?.build;
        expect(wanted("auto")).toBe("b101");
        expect(wanted("auto", ["b101"])).toBe("b100");
        expect(wanted("ask")).toBe("b100");
        expect(wanted("pin")).toBe("b100");
    });

    it("reads a release's checksums from GitHub's list", () => {
        const [read] = releases.readReleaseList(
            [
                {
                    tag_name: "b102",
                    draft: false,
                    prerelease: false,
                    published_at: "2026-01-01T00:00:00Z",
                    assets: [{ name: "a.zip", digest: `sha256:${HASH}` }, { name: "b.zip" }]
                }
            ],
            Date.parse("2026-02-01")
        );
        expect(read!.assets).toEqual({ "a.zip": HASH });
    });
});

describe("Ollama on a model server", () => {
    const ports = (version: string | null, speeds: (number | null)[], deployed: string[]) => ({
        deploy: async (image: string) => {
            deployed.push(image);
            return true;
        },
        version: async () => version,
        speed: async () => speeds.shift() ?? null
    });
    const target = { image: "new", version: "1.0.0" };

    it("keeps a newer image that answers, and goes back from one that does not or is slower", async () => {
        const kept: string[] = [];
        await expect(ollama.changeImage(ports("1.0.0", [20, 19], kept), "old", target)).resolves.toBe(
            "updated"
        );
        expect(kept).toEqual(["new"]);
        for (const failing of [ports(null, [20], []), ports("1.0.0", [20, 5], [])])
            await expect(ollama.changeImage(failing, "old", target)).resolves.toBe("rolled_back");
    });

    it("takes a release a day old, never a fresh one", () => {
        const list = [
            { tag_name: "v0.2.0", draft: false, prerelease: false, published_at: "2026-01-09T12:00:00Z" },
            { tag_name: "v0.1.0", draft: false, prerelease: false, published_at: "2026-01-01T00:00:00Z" }
        ];
        expect(ollama.newestOllama(list, Date.parse("2026-01-10T00:00:00Z"))!.version).toBe("0.1.0");
        expect(ollama.versionOfImage("ollama/ollama:0.1.0")).toBe("0.1.0");
        expect(ollama.versionOfImage("someone/else:1")).toBeNull();
    });
});

describe("a computer's model in Code", () => {
    it("is named to the API as the picker names it, slashes and colons included", () => {
        const id = local.localModelId({
            runnerId: "0190a000-0000-7000-8000-000000000001",
            server: "ollama",
            host: "loopback",
            model: "hf.co/org/repo:Q4_K_M"
        });
        const catalogue = [
            {
                provider: local.LOCAL_MODELS_PROVIDER,
                name: "Your computers",
                payers: ["own" as const],
                models: [{ provider: local.LOCAL_MODELS_PROVIDER, model: id, name: id }]
            }
        ];
        expect(
            routeFor(
                `${local.LOCAL_MODELS_PROVIDER}/${id}`,
                POLAR_ROUTING_DEFAULTS,
                catalogue as never
            )
        ).toMatchObject({ choice: { provider: local.LOCAL_MODELS_PROVIDER, model: id } });
    });
});

describe("what a desktop says about its engines", () => {
    it("is read only from one that announces the feature", () => {
        const localEngine = { stopped: false, loaded: [], llama: { bad: [] }, settings: [], speeds: [] };
        expect(localEngineOf({ features: ["local-install"], localEngine })).toBeNull();
        expect(localEngineOf({ features: ["local-engine"], localEngine })).toEqual(localEngine);
    });
});
