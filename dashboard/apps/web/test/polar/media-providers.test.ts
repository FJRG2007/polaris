/** The image and video models offered, and what each provider is sent. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { url: string; init: RequestInit }[]);
const answers = vi.hoisted(() => [] as Response[]);

vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest: async (url: string, init: RequestInit) => {
        sent.push({ url, init });
        return answers.shift() ?? new Response("{}", { status: 500 });
    },
    readCapped: async (response: Response) => new Uint8Array(await response.arrayBuffer())
}));

vi.mock("@/lib/polar/access", () => ({ polarCredentialFor: vi.fn(), polarKeySources: vi.fn() }));

import * as catalog from "@/lib/polar/media/catalog";
import * as providers from "@/lib/polar/media/providers";
import { catalogMatches, IMAGE_MODELS } from "@/lib/polar/gateway/media";

const PNG = { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
const b64 = Buffer.from("picture").toString("base64");
const json = (body: unknown) => new Response(JSON.stringify(body));
const model = (id: string) => catalog.mediaModel(id)!;

beforeEach(() => {
    sent.length = 0;
    answers.length = 0;
});

describe("the models offered", () => {
    it("offers none that its provider shut down", () => {
        const ids = IMAGE_MODELS.map((entry) => entry.model);
        for (const dead of ["dall-e-3", "gpt-image-1", "imagen-4.0-generate-001", "grok-2-image"]) {
            expect(ids).not.toContain(dead);
        }
    });

    it("answers a shut-down id with a live model of the same provider", () => {
        const held = new Set(["openai", "google-ai"]);
        const found = catalogMatches(IMAGE_MODELS, "openai/gpt-image-1", held);
        expect(found[0]?.provider).toBe("openai");
        expect(found[0]?.model).toBe("gpt-image-2.5-flare");
        expect(catalogMatches(IMAGE_MODELS, "imagen-4.0-generate-001", held)[0]?.provider).toBe(
            "google-ai"
        );
    });

    it("falls back to a sibling when a stored pick is gone, then to the first", () => {
        const usable = catalog.usableMediaModels({ kind: "image" }, new Set(["openai", "xai"]));
        expect(catalog.pickMediaModel(usable, "xai/grok-2-image")?.provider).toBe("xai");
        expect(catalog.pickMediaModel(usable, "fal/gone", null)?.model).toBe("gpt-image-2.5-flare");
        expect(catalog.pickMediaModel([], "openai/gpt-image-2.5-flare")).toBeNull();
    });

    it("offers only models that can edit for an edit", () => {
        const usable = catalog.usableMediaModels({ kind: "image", edit: true }, new Set(["fal"]));
        expect(usable).toEqual([]);
    });
});

describe("what a provider is sent", () => {
    it("sends OpenAI the picture and a mask, and reads the cost off its tokens", async () => {
        answers.push(
            json({
                data: [{ b64_json: b64 }],
                usage: {
                    output_tokens: 1000,
                    input_tokens_details: { image_tokens: 1000, text_tokens: 1000 }
                }
            })
        );
        const answer = await providers.requestImage({
            model: model("openai/gpt-image-2.5-flare"),
            apiKey: "k",
            prompt: "a hat",
            aspect: null,
            source: PNG,
            mask: PNG
        });
        expect(sent[0]!.url).toBe("https://api.openai.com/v1/images/edits");
        const body = new TextDecoder().decode(sent[0]!.init.body as Uint8Array);
        expect(body).toContain('name="mask"');
        expect(body).toContain('name="image[]"');
        expect(answer.costUsd).toBeCloseTo(0.043);
    });

    it("sends Gemini a hard mask with its role", async () => {
        answers.push(
            json({ steps: [{ type: "model_output", content: [{ type: "image", data: b64 }] }] })
        );
        await providers.requestImage({
            model: model("google-ai/gemini-nano-banana-3"),
            apiKey: "k",
            prompt: "a hat",
            aspect: null,
            source: PNG,
            mask: PNG
        });
        const body = JSON.parse(sent[0]!.init.body as string);
        expect(body.input[1].annotations).toEqual([
            { type: "image_metadata", reference_type: "mask" }
        ]);
        expect(body.response_modalities).toEqual(["text", "image"]);
    });

    it("sends xAI the marked copy beside the picture", async () => {
        answers.push(json({ data: [{ b64_json: b64 }] }));
        await providers.requestImage({
            model: model("xai/grok-imagine-image-2.0"),
            apiKey: "k",
            prompt: "a hat",
            aspect: null,
            source: PNG,
            marked: PNG
        });
        const body = JSON.parse(sent[0]!.init.body as string);
        expect(body.images).toHaveLength(2);
        expect(body.prompt).toContain("never draw the marks");
    });

    it("says why in a code, never in the provider's words", async () => {
        answers.push(new Response("secret internals", { status: 401 }));
        const error = await providers
            .requestImage({
                model: model("xai/grok-imagine-image-2.0"),
                apiKey: "k",
                prompt: "p",
                aspect: null
            })
            .catch((caught: providers.MediaError) => caught);
        expect((error as providers.MediaError).code).toBe("key");
        expect((error as Error).message).not.toContain("secret");
    });

    it("never carries a key to another host on a redirect", async () => {
        answers.push(
            new Response(null, { status: 302, headers: { location: "https://cdn.example/v.mp4" } }),
            new Response("video")
        );
        await providers.downloadMedia("https://api.example/v", { authorization: "Bearer k" }, 100);
        expect(sent[1]!.init.headers).toEqual({});
    });

    it("asks Google for the file it named, on Google's own address", async () => {
        answers.push(
            json({
                steps: [
                    {
                        type: "model_output",
                        content: [{ type: "video", uri: "https://evil.example/files/abc:download" }]
                    }
                ]
            }),
            json({ state: "ACTIVE" }),
            new Response("video")
        );
        await providers.googleVideo(
            {
                model: model("google-ai/gemini-omni-1.2-flash"),
                apiKey: "k",
                prompt: "p",
                aspect: "16:9",
                seconds: 6
            },
            async () => undefined
        );
        expect(sent.slice(1).map((call) => new URL(call.url).host)).toEqual([
            "generativelanguage.googleapis.com",
            "generativelanguage.googleapis.com"
        ]);
    });
});
