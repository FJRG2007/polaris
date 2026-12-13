/**
 * Test on a providers row: the chat address it links to, what the chat reads
 * back from it, the model it picks, and when the action is offered at all.
 */

import { describe, expect, it } from "vitest";
import { testable, tryChoice, tryProviderHref, tryProviderOf, withoutTry } from "@/lib/polar/try-provider";

describe("the address", () => {
    it("links to the chat with the provider", () => {
        expect(tryProviderHref("groq")).toBe("/polar?try=groq");
        expect(tryProviderOf("?try=groq")).toBe("groq");
        expect(tryProviderOf(new URL(`https://x.test${tryProviderHref("google-ai")}`).search)).toBe("google-ai");
    });

    it("ignores anything that is not a provider slug", () => {
        expect(tryProviderOf("")).toBeNull();
        expect(tryProviderOf("?try=")).toBeNull();
        expect(tryProviderOf("?try=%3Cscript%3E")).toBeNull();
        expect(tryProviderOf(`?try=${"a".repeat(81)}`)).toBeNull();
    });

    it("drops the request and keeps everything else", () => {
        expect(withoutTry("/polar", "?try=groq")).toBe("/polar");
        expect(withoutTry("/polar", "?new=1&try=groq", "#x")).toBe("/polar?new=1#x");
    });
});

describe("the model it picks", () => {
    const providers = [
        { provider: "groq", models: [{ provider: "groq", model: "llama-a" }, { provider: "groq", model: "llama-b" }] },
        { provider: "xai", models: [] }
    ];

    it("is the provider's first model", () => {
        expect(tryChoice(providers, "groq", "balanced")).toEqual({
            kind: "language",
            provider: "groq",
            model: "llama-a",
            intelligence: "balanced",
            payer: null
        });
    });

    it("is nothing when the picker offers the provider no model", () => {
        expect(tryChoice(providers, "xai", "balanced")).toBeNull();
        expect(tryChoice(providers, "openai", "balanced")).toBeNull();
    });
});

describe("when Test is offered", () => {
    it("needs a key that is on and not expired", () => {
        expect(testable({ usable: 1 })).toBe(true);
        expect(testable({ usable: 0 })).toBe(false);
    });
});
