import { describe, expect, it } from "vitest";
import { requestTags, TAGS_MOST } from "@/lib/polar/gateway/tags";
import { answeredHeaders } from "@/lib/polar/gateway/answer-headers";

describe("request tags", () => {
    it("reads the header and metadata, the header winning", () => {
        const headers = new Headers({ "x-polar-tags": "Feature=report, customer=acme" });
        expect(requestTags(headers, { feature: "other", seat: 3 })).toEqual([
            "feature:report",
            "customer:acme",
            "seat:3"
        ]);
    });

    it("leaves out what does not fit and never throws", () => {
        const metadata = { "bad key": "x", long: "y".repeat(81), nested: { a: 1 }, ok: "yes" };
        expect(requestTags(undefined, metadata)).toEqual(["ok:yes"]);
        expect(requestTags(undefined, "text")).toEqual([]);
        expect(requestTags(undefined, [1])).toEqual([]);
    });

    it("keeps a bounded number", () => {
        const metadata = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "v"]));
        expect(requestTags(undefined, metadata)).toHaveLength(TAGS_MOST);
    });
});

describe("who answered", () => {
    it("names the model, the provider and the refusals", () => {
        expect(answeredHeaders({ provider: "openai", model: "gpt-a" }, 2)).toEqual({
            "x-polar-model": "gpt-a",
            "x-polar-provider": "openai",
            "x-polar-fallbacks": "2"
        });
        expect(answeredHeaders(null, 0)).toEqual({ "x-polar-fallbacks": "0" });
    });
});
