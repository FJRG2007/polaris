// @vitest-environment jsdom

/** A full model id pasted into a picker's search finds the listed model. */

import userEvent from "@testing-library/user-event";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { isModelId } from "@/lib/polar/model-id";
import { instanceModelSlug } from "@/lib/agents/repo-model";
import { CodeModelPicker } from "@/components/polar/code-model-picker";
import { codeSourcesFor } from "@/lib/polar/agents/code-sources";
import { modelIndex, searchModels } from "@/components/polar/elements/model-selector";

const ACCOUNT = "0190c6a0-0000-7000-8000-0000000000b2";
const PROVIDER = `chatgpt-plan.${ACCOUNT}`;
const PASTED = `polaris/${PROVIDER}/gpt-6.3-astra`;

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("isModelId", () => {
    it("takes every id form of a listed model, trimmed", () => {
        for (const typed of [PASTED, ` "${PASTED}", `, `${PROVIDER}/gpt-6.3-astra`, "gpt-6.3-astra"])
            expect(isModelId(typed, PROVIDER, "gpt-6.3-astra")).toBe(true);
        expect(isModelId(instanceModelSlug("ollama", "llama4:8b")!, "ollama", "llama4:8b")).toBe(true);
    });

    it("matches no other model and no other account", () => {
        expect(isModelId(PASTED, PROVIDER, "gpt-6.3")).toBe(false);
        expect(isModelId(PASTED, "chatgpt-plan.other", "gpt-6.3-astra")).toBe(false);
        expect(isModelId("", PROVIDER, "gpt-6.3-astra")).toBe(false);
    });
});

describe("the chat picker's search", () => {
    it("puts the pasted id's model first", () => {
        const providers = [
            {
                provider: PROVIDER,
                name: "ChatGPT",
                payers: ["own" as const],
                models: ["gpt-6.3-astra-mini", "gpt-6.3-astra"].map((model) => ({
                    provider: PROVIDER,
                    model,
                    name: model.toUpperCase(),
                    reasoning: false
                }))
            }
        ];
        const found = searchModels(providers, modelIndex(providers), PASTED);
        expect(found[0]?.models[0]?.model).toBe("gpt-6.3-astra");
    });
});

describe("Code's model picker", () => {
    it("picks a pasted full id with Enter", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(JSON.stringify({ order: [], recent: [] })))
        );
        const sources = codeSourcesFor(
            [
                {
                    key: `codex:${ACCOUNT}`,
                    cli: "codex",
                    readiness: "ready",
                    accountId: ACCOUNT,
                    account: "me@example.test",
                    mine: true,
                    machine: false,
                    apiKey: false,
                    env: "CODEX_CHATGPT_AUTH"
                }
            ],
            [
                { provider: "openai", model: "gpt-6.3", name: "GPT-6.3" },
                { provider: "openai", model: "gpt-6.3-astra", name: "Astra" }
            ]
        );
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(
            <CodeModelPicker sources={sources} value={null} onChange={onChange} automatic disabled={false} />,
            { wrapper: MessagesWrapper }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.click(await screen.findByRole("textbox"));
        await user.paste(PASTED);
        await user.keyboard("{Enter}");
        expect(onChange).toHaveBeenCalledWith({
            source: `account:${ACCOUNT}`,
            provider: "openai",
            model: "gpt-6.3-astra"
        });
    });
});
