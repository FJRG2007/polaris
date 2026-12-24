/**
 * Test on a providers row: the chat address it links to, what the chat reads
 * back from it, the model it picks, and when the action is offered at all.
 */

import { describe, expect, it } from "vitest";
import {
    testable,
    testBlocked,
    tryChoice,
    tryKeyOwnerOf,
    tryPayerOf,
    tryProviderHref,
    tryProviderOf,
    withoutTry
} from "@/lib/polar/try-provider";

describe("the address", () => {
    it("links to the chat with the provider", () => {
        expect(tryProviderHref("groq")).toBe("/polar?try=groq");
        expect(tryProviderOf("?try=groq")).toBe("groq");
        expect(tryProviderOf(new URL(`https://x.test${tryProviderHref("google-ai")}`).search)).toBe(
            "google-ai"
        );
    });

    it("carries whose keys the test spends", () => {
        expect(tryProviderHref("groq", "instance")).toBe("/polar?try=groq&payer=instance");
        expect(tryPayerOf("?try=groq&payer=instance")).toBe("instance");
        expect(tryPayerOf("?try=groq&payer=own")).toBe("own");
        expect(tryPayerOf("?try=groq&payer=someone")).toBeNull();
        expect(tryPayerOf("?try=groq")).toBeNull();
    });

    it("carries the one owner whose keys alone the test spends", () => {
        expect(tryProviderHref("groq", "own", "org")).toBe("/polar?try=groq&payer=own&keys=org");
        expect(tryKeyOwnerOf("?try=groq&payer=own&keys=org")).toBe("org");
        expect(tryKeyOwnerOf("?try=groq&keys=account")).toBe("account");
        expect(tryKeyOwnerOf("?try=groq&keys=instance")).toBeNull();
        expect(tryKeyOwnerOf("?try=groq")).toBeNull();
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
        expect(withoutTry("/polar", "?try=groq&payer=instance")).toBe("/polar");
        expect(withoutTry("/polar", "?try=groq&payer=own&keys=org")).toBe("/polar");
    });
});

describe("the model it picks", () => {
    const providers = [
        {
            provider: "groq",
            models: [
                { provider: "groq", model: "llama-a" },
                { provider: "groq", model: "llama-b" }
            ]
        },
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

    it("pays with the owner the table asked for, and only when that owner reaches the provider", () => {
        const paid = [
            {
                provider: "groq",
                payers: ["own" as const],
                models: [{ provider: "groq", model: "llama-a" }]
            }
        ];
        expect(tryChoice(paid, "groq", "balanced", "own")).toMatchObject({
            model: "llama-a",
            payer: "own"
        });
        expect(tryChoice(paid, "groq", "balanced", "instance")).toBeNull();
    });

    it("spends only the owner the table asked for", () => {
        expect(tryChoice(providers, "groq", "balanced", "own", "org")).toMatchObject({
            payer: "own",
            keyOwner: "org"
        });
        expect(tryChoice(providers, "groq", "balanced", "own")).not.toHaveProperty("keyOwner");
    });

    it("is nothing when the picker offers the provider no model", () => {
        expect(tryChoice(providers, "xai", "balanced")).toBeNull();
        expect(tryChoice(providers, "openai", "balanced")).toBeNull();
    });
});

describe("when Test is offered", () => {
    it("needs a key that is on and not expired", () => {
        expect(testable({ usable: 1, reachable: true })).toBe(true);
        expect(testable({ usable: 0, reachable: true })).toBe(false);
        expect(testBlocked({ usable: 0, reachable: false })).toBe("noKey");
    });

    it("needs one of those keys to answer the reader's own chats", () => {
        expect(testable({ usable: 2, reachable: false })).toBe(false);
        expect(testBlocked({ usable: 2, reachable: false })).toBe("notForYou");
    });
});
