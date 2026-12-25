/**
 * Filling the catalog from the model's own published data: the Hub list asked
 * with `expand` gives parameters, GGUF context and license; OpenRouter links a
 * hosted model to its weights; a stored row keeps what the background job
 * learned instead of the next refresh erasing it; and a repository's facts
 * patch every row holding its weights without guessing.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { upsertOf } from "@/lib/marketplace/refresh";
import { factsPatch } from "@/lib/marketplace/enrich";
import {
    HUB_EXPAND,
    normalizeHub,
    normalizeOpenRouter,
    publishedParams,
    repoIdOf
} from "@/lib/marketplace/normalize";

const hubList = JSON.parse(
    readFileSync(join(__dirname, "fixtures", "hub-list-expanded.json"), "utf8")
) as unknown;

describe("the Hub list with expand", () => {
    const rows = normalizeHub(hubList, false);

    it("asks for every field the row reads", () => {
        expect(HUB_EXPAND).toEqual(
            expect.arrayContaining([
                "pipeline_tag",
                "tags",
                "downloads",
                "createdAt",
                "safetensors",
                "gguf",
                "cardData"
            ])
        );
    });

    it("reads the publisher's parameter count, license and the task's modalities", () => {
        const chat = rows.find((row) => row.modelId === "example-org/Example-Chat-4B")!;
        expect(chat.paramsB).toBe(4.02);
        expect(chat.paramsPublished).toBe(true);
        expect(chat.license).toBe("apache-2.0");
        expect(chat.inputs).toBe(",text,");
        expect(chat.outputs).toBe(",text,");
        expect(chat.contextTokens).toBeNull();
        expect(chat.weightsRepo).toBe("example-org/Example-Chat-4B");
    });

    it("takes the GGUF summary's size and context, and a card license given as a list", () => {
        const vision = rows.find((row) => row.modelId === "example-org/Example-Vision-GGUF")!;
        expect(vision.paramsB).toBe(7.62);
        expect(vision.contextTokens).toBe(32768);
        expect(vision.license).toBe("mit");
        expect(vision.inputs).toBe(",text,image,");
    });

    it("leaves unknown what nobody published, and tolerates a malformed field", () => {
        const unsized = rows.find((row) => row.modelId === "example-org/Example-Unsized")!;
        expect(unsized.paramsB).toBeNull();
        expect(unsized.paramsPublished).toBe(false);
        expect(unsized.license).toBe("");
        expect(unsized.inputs).toBe("");
        expect(unsized.contextTokens).toBeNull();
    });
});

describe("OpenRouter's link to the weights", () => {
    it("keeps a valid hugging_face_id and drops anything else", () => {
        const rows = normalizeOpenRouter({
            data: [
                {
                    id: "example/open-8b",
                    hugging_face_id: "example-org/Open-8B",
                    is_open_weight: true
                },
                { id: "example/closed", hugging_face_id: null },
                { id: "example/odd", hugging_face_id: "../../etc" }
            ]
        });
        expect(rows.map((row) => row.weightsRepo)).toEqual(["example-org/Open-8B", "", ""]);
    });

    it("validates repository ids and published totals", () => {
        expect(repoIdOf("a/b")).toBe("a/b");
        expect(repoIdOf("not a repo")).toBe("");
        expect(publishedParams(null, "x", 500, 8_030_000_000)).toBe(8.03);
        expect(publishedParams(undefined)).toBeNull();
    });
});

describe("storing a refreshed row", () => {
    const base = normalizeOpenRouter({ data: [{ id: "example/Model-7B", name: "Model 7B" }] })[0]!;

    it("never erases a stored license, weights link or context with an unpublished one", () => {
        const { update, create } = upsertOf({
            ...base,
            license: "",
            weightsRepo: "",
            contextTokens: null
        });
        expect(update).not.toHaveProperty("license");
        expect(update).not.toHaveProperty("weightsRepo");
        expect(update).not.toHaveProperty("contextTokens");
        expect(create.weightsRepo).toBe("");
    });

    it("lets a published size replace a stored one, never a size read off the name", () => {
        expect(upsertOf({ ...base, paramsB: 7, paramsPublished: false }).update).not.toHaveProperty(
            "paramsB"
        );
        expect(upsertOf({ ...base, paramsB: 7.24, paramsPublished: true }).update).toMatchObject({
            paramsB: 7.24
        });
        expect(upsertOf({ ...base, paramsB: 7, paramsPublished: false }).create.paramsB).toBe(7);
        expect(upsertOf(base).update).not.toHaveProperty("paramsPublished");
        expect(upsertOf(base).create).not.toHaveProperty("paramsPublished");
    });
});

describe("factsPatch", () => {
    const facts = { paramsB: 8.03, contextLength: 131_072 };

    it("replaces a size read off the name with the published one", () => {
        expect(
            factsPatch({ source: "huggingface", paramsB: 8, contextTokens: null }, facts)
        ).toEqual({ paramsB: 8.03, contextTokens: 131_072 });
    });

    it("keeps a provider's served context and fills only a missing one", () => {
        expect(
            factsPatch({ source: "openrouter", paramsB: 8.03, contextTokens: 32_768 }, facts)
        ).toEqual({});
        expect(
            factsPatch({ source: "models.dev", paramsB: null, contextTokens: null }, facts) // enigma:allow-private-value - public model catalog name
        ).toEqual({ paramsB: 8.03, contextTokens: 131_072 });
    });

    it("writes nothing that was not published", () => {
        expect(
            factsPatch(
                { source: "huggingface", paramsB: 3, contextTokens: 4096 },
                { paramsB: null, contextLength: null }
            )
        ).toEqual({});
    });
});
