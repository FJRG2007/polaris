/**
 * The stored slug of a model a run reaches through this instance: it must pass
 * the model-name shape, survive ids with a tag or a path (`qwen3:8b`,
 * `hf.co/org/model`), and never be mistaken for a provider's model.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import { compatModelOf, instanceModelSlug, isInstanceModel, unavailableFor } from "@/lib/agents/repo-model";

describe("instance model slugs", () => {
    it.each([
        ["chatgpt-plan", "gpt-6.3-astra"],
        ["computer-models", "qwen3:8b"],
        ["server-models", "hf.co/org/Model-7B:Q4_K_M"],
        ["claude-subscription", "opus"],
        ["server-models", "_odd name"],
        ["server-models", "\u00e9l\u00e8ve"],
        ["server-models", "Zeta-1"]
    ])("round-trips %s %s", (provider, model) => {
        const slug = instanceModelSlug(provider, model)!;
        expect(core.agentModelSchema.safeParse(slug).success).toBe(true);
        expect(compatModelOf(slug)).toBe(`${provider}/${model}`);
        expect(isInstanceModel(slug)).toBe(true);
    });

    it("leaves a plain id readable and refuses one too long to store", () => {
        expect(instanceModelSlug("chatgpt-plan", "gpt-6.3-astra")).toBe("polaris/chatgpt-plan/gpt-6.3-astra");
        expect(instanceModelSlug("server-models", "x".repeat(200))).toBeNull();
    });

    it("is not read from a provider's own slug or a damaged one", () => {
        for (const slug of ["openai/gpt-5", "anthropic/claude-opus", "polaris", "polaris/chatgpt-plan", "polaris/a/b/c", "polaris/p/bad_Z9", "polaris/p/_FF"])
            expect(compatModelOf(slug)).toBeNull();
    });
});

describe("which sources a run on this execution can use", () => {
    const choices = {
        unavailable: { "machine:claude": "machine" as const },
        viaInstance: ["polar:chatgpt-plan", "polar:computer-models"],
        publicAddress: false
    };

    it("greys the instance-served sources on GitHub's runners when there is no public address", () => {
        expect(unavailableFor(choices, "actions")).toEqual({
            "machine:claude": "machine",
            "polar:chatgpt-plan": "address",
            "polar:computer-models": "address"
        });
    });

    it("keeps them usable on the pool's own runners and on the server", () => {
        for (const execution of ["runners", "server", undefined, null])
            expect(unavailableFor(choices, execution)).toEqual({ "machine:claude": "machine" });
    });

    it("keeps them usable on GitHub's runners once the address is public, and keeps a harder reason", () => {
        const open = { ...choices, publicAddress: true, unavailable: { "polar:chatgpt-plan": "polar" as const } };
        expect(unavailableFor(open, "actions")).toEqual({ "polar:chatgpt-plan": "polar" });
    });
});
