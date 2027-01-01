// @vitest-environment jsdom
/**
 * The model picker's search: a typo still finds the model, nonsense says
 * nothing matches, Enter takes the top result, and Escape empties the field
 * before it closes the menu.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ModelChoice } from "@/lib/polar/shared";
import { resetPickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { distinctNames } from "@/lib/agents/model-names";
import { firstModels, MODELS_PAGE } from "@/components/polar/elements/model-picker-menu";
import {
    ModelSelector,
    type ModelSelectorProvider
} from "@/components/polar/elements/model-selector";

const PROVIDERS: ModelSelectorProvider[] = [
    {
        provider: "anthropic",
        name: "Anthropic",
        payers: ["own"],
        models: [
            {
                provider: "anthropic",
                model: "claude-sonnet",
                name: "Claude Sonnet",
                reasoning: true
            },
            { provider: "anthropic", model: "claude-haiku", name: "Claude Haiku", reasoning: true }
        ]
    },
    {
        provider: "openai",
        name: "OpenAI",
        payers: ["own"],
        models: [{ provider: "openai", model: "gpt-5", name: "GPT-5", reasoning: true }]
    }
];

afterEach(cleanup);

function open(onChoice = vi.fn()) {
    render(<ModelSelector providers={PROVIDERS} choice={null} onChoice={onChoice} />, {
        wrapper: MessagesWrapper
    });
    fireEvent.pointerDown(screen.getByTitle("Model, intelligence and key"), {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse"
    });
    return onChoice;
}

describe("the model search", () => {
    it("finds a model by a misspelled name and keeps its provider heading", async () => {
        open();
        fireEvent.change(await screen.findByLabelText("Find a model"), {
            target: { value: "sonet" }
        });
        expect(screen.getByText("Claude Sonnet")).toBeTruthy();
        expect(screen.getByText("Anthropic")).toBeTruthy();
        expect(screen.queryByText("GPT-5")).toBeNull();
        expect(screen.queryByText("OpenAI")).toBeNull();
    });

    it("says when nothing matches", async () => {
        open();
        fireEvent.change(await screen.findByLabelText("Find a model"), {
            target: { value: "zzqqxx" }
        });
        expect(screen.getByText("No models match")).toBeTruthy();
        expect(screen.queryByText("Claude Sonnet")).toBeNull();
    });

    it("takes the top result on Enter", async () => {
        const onChoice = open();
        const field = await screen.findByLabelText("Find a model");
        fireEvent.change(field, { target: { value: "gpt5" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() =>
            expect(onChoice).toHaveBeenCalledWith(
                expect.objectContaining({ provider: "openai", model: "gpt-5" })
            )
        );
    });

    it("empties the search on Escape before closing", async () => {
        open();
        const field = (await screen.findByLabelText("Find a model")) as HTMLInputElement;
        fireEvent.change(field, { target: { value: "haiku" } });
        fireEvent.keyDown(field, { key: "Escape" });
        expect(field.value).toBe("");
        expect(screen.getByText("GPT-5")).toBeTruthy();
        fireEvent.keyDown(field, { key: "Escape" });
        await waitFor(() => expect(screen.queryByLabelText("Find a model")).toBeNull());
    });
});

describe("narrowing the list", () => {
    const fetched = vi.fn();
    const catalog: ModelSelectorProvider[] = [
        ...PROVIDERS,
        {
            provider: "openrouter",
            name: "OpenRouter",
            payers: ["own"],
            typedModels: true,
            models: Array.from({ length: 9 }, (_, index) => ({
                provider: "openrouter",
                model: `acme/m-${index}`,
                name: `Router ${index}`,
                reasoning: false,
                costInput: index === 8 ? 0 : 2,
                costOutput: index === 8 ? 0 : 4
            }))
        }
    ];
    const menu = async (onChoice = vi.fn(), choice: ModelChoice | null = null) => {
        fetched.mockReset();
        fetched.mockImplementation(
            async () => new Response(JSON.stringify({ order: [], recent: [], favorites: [] }))
        );
        vi.stubGlobal("fetch", fetched);
        resetPickerPrefs();
        render(<ModelSelector providers={catalog} choice={choice} onChoice={onChoice} />, {
            wrapper: MessagesWrapper
        });
        fireEvent.pointerDown(screen.getByTitle("Model, intelligence and key"), {
            button: 0,
            ctrlKey: false,
            pointerType: "mouse"
        });
        await screen.findByLabelText("Find a model");
        return onChoice;
    };
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        resetPickerPrefs();
    });

    it("opens on a few models of each provider, and on all of one when asked", async () => {
        await menu();
        expect(screen.getByText("Router 4")).toBeTruthy();
        expect(screen.queryByText("Router 5")).toBeNull();
        fireEvent.click(screen.getByRole("menuitem", { name: "All 9 models" }));
        expect(await screen.findByText("Router 8")).toBeTruthy();
        expect(screen.queryByText("GPT-5")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "All providers" }));
        expect(await screen.findByText("GPT-5")).toBeTruthy();
    });

    it("shows only what passes a filter", async () => {
        await menu();
        fireEvent.click(screen.getByRole("button", { name: "Free" }));
        expect(await screen.findByText("Router 8")).toBeTruthy();
        expect(screen.queryByText("Router 0")).toBeNull();
        expect(screen.queryByText("GPT-5")).toBeNull();
    });

    it("stars a model, keeps it on top and saves it", async () => {
        await menu();
        fireEvent.click(screen.getByRole("button", { name: "Add GPT-5 to favorites" }));
        expect(await screen.findAllByText("GPT-5")).toHaveLength(2);
        const put = fetched.mock.calls.find(([, init]) => init?.method === "PUT");
        expect(JSON.parse(String(put?.[1]?.body))).toEqual({ favorites: ["polar:openai|gpt-5"] });
    });

    it("sends an id nobody lists to a provider that takes one", async () => {
        const onChoice = await menu();
        fireEvent.change(screen.getByLabelText("Find a model"), {
            target: { value: "acme/next-1" }
        });
        fireEvent.click(await screen.findByRole("menuitem", { name: /Use acme\/next-1/ }));
        expect(onChoice).toHaveBeenCalledWith(
            expect.objectContaining({ provider: "openrouter", model: "acme/next-1" })
        );
    });

    it("names a model that is in no list by its id", async () => {
        await menu(vi.fn(), {
            kind: "language",
            provider: "openrouter",
            model: "acme/next-1",
            intelligence: "balanced",
            payer: null
        });
        expect(screen.getByTitle("Model, intelligence and key").textContent).toBe("acme/next-1");
    });
});

describe("a long catalog", () => {
    const many: ModelSelectorProvider[] = [
        {
            provider: "openrouter",
            name: "OpenRouter",
            payers: ["own"],
            models: Array.from({ length: MODELS_PAGE + 15 }, (_, index) => ({
                provider: "openrouter",
                model: `m-${index}`,
                name: `Model ${index}`,
                reasoning: false
            }))
        }
    ];

    it("draws a page of models, the rest as the list is scrolled to its end", async () => {
        render(<ModelSelector providers={many} choice={null} onChoice={vi.fn()} />, {
            wrapper: MessagesWrapper
        });
        fireEvent.pointerDown(screen.getByTitle("Model, intelligence and key"), {
            button: 0,
            ctrlKey: false,
            pointerType: "mouse"
        });
        await screen.findByText("Model 0");
        expect(screen.queryByText(`Model ${MODELS_PAGE}`)).toBeNull();
        fireEvent.click(screen.getByRole("menuitem", { name: "Show more" }));
        expect(await screen.findByText(`Model ${MODELS_PAGE + 14}`)).toBeTruthy();
        expect(screen.queryByRole("menuitem", { name: "Show more" })).toBeNull();
    });

    it("cuts the providers to the first models in their order", () => {
        const { shown, more } = firstModels(PROVIDERS, 2);
        expect(shown.map((entry) => [entry.provider, entry.models.length])).toEqual([
            ["anthropic", 2]
        ]);
        expect(more).toBe(true);
        expect(firstModels(PROVIDERS, 3).more).toBe(false);
    });
});

describe("model names in one provider", () => {
    it("tells apart models a provider lists under one name, and leaves the rest alone", () => {
        const rows = distinctNames([
            { model: "qwen7b", name: "Qwen4 35B" },
            { model: "qwen-coder", name: "qwen4 35b" },
            { model: "deepseek-r1", name: "Qwen4 35B Thinking" },
            { model: "solo", name: "solo" }
        ]);
        expect(rows.map((row) => row.name)).toEqual([
            "Qwen4 35B - qwen7b",
            "qwen4 35b - qwen-coder",
            "Qwen4 35B Thinking",
            "solo"
        ]);
    });
});

describe("the Automatic row", () => {
    const ROUTES = [{ id: "auto:fast", kind: "strategy" as const, strategy: "fast" as const }];

    it("is one row whose variants open under it", async () => {
        const onChoice = vi.fn();
        render(
            <ModelSelector
                providers={PROVIDERS}
                routes={ROUTES}
                choice={null}
                onChoice={onChoice}
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.pointerDown(screen.getByTitle("Model, intelligence and key"), {
            button: 0,
            ctrlKey: false,
            pointerType: "mouse"
        });
        await screen.findByLabelText("Find a model");
        expect(screen.queryByText("Automatic - fastest")).toBeNull();
        fireEvent.click(screen.getByLabelText("Show variants"));
        fireEvent.click(screen.getByRole("menuitem", { name: /Automatic - fastest/ }));
        expect(onChoice).toHaveBeenCalledWith(expect.objectContaining({ model: "auto:fast" }));
    });
});
