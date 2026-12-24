// @vitest-environment jsdom

/**
 * A repository's model is chosen in Polar Code's own picker, not typed: every
 * connected source is listed, a source the run cannot reach on the repository's
 * execution is grayed with the reason and cannot be picked (a plan or a
 * computer's model needs the instance to be reachable from GitHub's runners),
 * Automatic is the default and stores its word, and a model stores the slug a
 * run takes: `provider/model` for a key, `polaris/provider/model` for a plan.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { repoSlugKey } from "@/lib/agents/repo-model";
import type { RepoModelChoices } from "@/lib/agents/repo-model-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { resetPickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { codeSourcesFor, polarSourcesFor } from "@/lib/polar/agents/code-sources";
import { pickFor, RepoModelField, slugOf } from "@/components/agents/repo-model-field";

const sources = [
    ...codeSourcesFor(
        [
            {
                key: "codex:plan",
                cli: "codex",
                readiness: "ready",
                accountId: "plan-2",
                account: "team@example.test",
                mine: true,
                machine: false,
                apiKey: false,
                env: "CODEX_CHATGPT_AUTH"
            }
        ],
        [{ provider: "openai", model: "gpt-fixture-astra", name: "GPT Fixture Astra" }]
    ),
    ...polarSourcesFor(
        [
            {
                provider: "groq",
                name: "Groq",
                payers: ["own"],
                typedModels: true,
                models: [{ provider: "groq", model: "fixture-small", name: "Fixture Small" }]
            }
        ],
        []
    )
];

const plan = polarSourcesFor(
    [
        {
            provider: "chatgpt-plan",
            name: "ChatGPT plan",
            payers: ["own"],
            models: [{ provider: "chatgpt-plan", model: "fixture-astra", name: "GPT Fixture Astra" }]
        }
    ],
    []
);
const PLAN_SLUG = "polaris/chatgpt-plan/fixture-astra";

const choices: RepoModelChoices = {
    sources: [...sources, ...plan],
    problems: [],
    slugs: {
        [repoSlugKey("polar:groq", "fixture-small")]: "groq/fixture-small",
        [repoSlugKey("polar:chatgpt-plan", "fixture-astra")]: PLAN_SLUG
    },
    unavailable: { "account:plan-2": "plan" },
    viaInstance: ["polar:chatgpt-plan"],
    publicAddress: true,
    prefixes: { "polar:groq": "groq" },
    efforts: {},
    names: { "groq/fixture-small": "Fixture Small", [PLAN_SLUG]: "GPT Fixture Astra" }
};

beforeEach(() => {
    resetPickerPrefs();
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
        clear: () => kept.clear()
    });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ order: [], recent: [] }), { status: 200 }))
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("which pick a stored model is", () => {
    it("is Automatic for the word and for nothing, the listed model for a stored slug, none for a stranger", () => {
        expect(pickFor("auto", choices)?.provider).toBe("auto");
        expect(pickFor("", choices)?.provider).toBe("auto");
        expect(pickFor("groq/fixture-small", choices)).toEqual({
            source: "polar:groq",
            provider: "groq",
            model: "fixture-small"
        });
        expect(pickFor("someone/else", choices)).toBeNull();
        // Before the sources arrive only Automatic can be read back.
        expect(pickFor("groq/fixture-small", null)).toBeNull();
    });

    it("reads a plan's stored slug back as the plan's model", () => {
        expect(pickFor(PLAN_SLUG, choices)).toEqual({
            source: "polar:chatgpt-plan",
            provider: "chatgpt-plan",
            model: "fixture-astra"
        });
    });

    it("stores a refused source's model never, a plan's model through the instance, a key's as its slug, and a typed id under the provider's prefix", () => {
        expect(slugOf({ source: "polar:chatgpt-plan", provider: "chatgpt-plan", model: "fixture-astra" }, choices)).toBe(
            PLAN_SLUG
        );
        expect(slugOf({ source: "polar:groq", provider: "groq", model: "fixture-small" }, choices)).toBe(
            "groq/fixture-small"
        );
        expect(slugOf({ source: "polar:groq", provider: "groq", model: "typed-by-hand" }, choices)).toBe(
            "groq/typed-by-hand"
        );
        expect(
            slugOf({ source: "account:plan-2", provider: "openai", model: "gpt-fixture-astra" }, choices)
        ).toBeNull();
    });
});

describe("the repository's model field", () => {
    it("lists the refused plan grayed with why, and a key's model that stores its slug", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<RepoModelField value="auto" onChange={onChange} choices={choices} />, {
            wrapper: MessagesWrapper
        });
        // Automatic is what a repository starts on, said in the field.
        expect(screen.getByRole("button", { name: /Automatic/ })).toBeTruthy();
        await user.click(screen.getByRole("button", { name: /Model/ }));
        const menu = await screen.findByRole("menu");
        expect(menu.textContent).toContain("ChatGPT plan");
        expect(menu.textContent).toContain("team@example.test");
        expect(menu.textContent).toMatch(/none of this plan's models can be called through polaris/i);

        const refused = screen.getAllByRole("menuitem", { name: /GPT Fixture Astra/ })[0]!;
        expect(refused.getAttribute("aria-disabled") ?? refused.getAttribute("data-disabled")).not.toBeNull();
        await user.click(refused);
        expect(onChange).not.toHaveBeenCalled();

        await user.click(screen.getByRole("menuitem", { name: /Fixture Small/ }));
        expect(onChange).toHaveBeenCalledWith("groq/fixture-small");
    });

    it("offers the ChatGPT plan's model on the pool's own runners and stores its slug", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<RepoModelField value="auto" onChange={onChange} choices={{ ...choices, publicAddress: false }} execution="runners" />, {
            wrapper: MessagesWrapper
        });
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await screen.findByRole("menu");
        const items = screen.getAllByRole("menuitem", { name: /GPT Fixture Astra/ });
        const usable = items.find((item) => (item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled")) === null)!;
        await user.click(usable);
        expect(onChange).toHaveBeenCalledWith(PLAN_SLUG);
    });

    it("grays it on GitHub's runners while the instance has no public address, and says why", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<RepoModelField value="auto" onChange={onChange} choices={{ ...choices, publicAddress: false }} execution="actions" />, {
            wrapper: MessagesWrapper
        });
        await user.click(screen.getByRole("button", { name: /Model/ }));
        const menu = await screen.findByRole("menu");
        expect(menu.textContent).toMatch(/GitHub's runners cannot reach this Polaris from the internet/);
        const items = screen.getAllByRole("menuitem", { name: /GPT Fixture Astra/ });
        for (const item of items) {
            expect(item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled")).not.toBeNull();
            await user.click(item);
        }
        expect(onChange).not.toHaveBeenCalled();
    });

    it("lets GitHub's runners use it once the instance has a public address", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<RepoModelField value="auto" onChange={onChange} choices={choices} execution="actions" />, {
            wrapper: MessagesWrapper
        });
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await screen.findByRole("menu");
        const items = screen.getAllByRole("menuitem", { name: /GPT Fixture Astra/ });
        const usable = items.find((item) => (item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled")) === null)!;
        await user.click(usable);
        expect(onChange).toHaveBeenCalledWith(PLAN_SLUG);
    });

    it("stores Automatic's word when Automatic is picked", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<RepoModelField value="groq/fixture-small" onChange={onChange} choices={choices} />, {
            wrapper: MessagesWrapper
        });
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.click(await screen.findByRole("menuitem", { name: /Automatic/ }));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith("auto"));
    });

    it("keeps a stored model that no source lists readable instead of blank", () => {
        render(<RepoModelField value="someone/legacy-model" onChange={() => undefined} choices={choices} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByRole("button", { name: /someone\/legacy-model/ })).toBeTruthy();
    });
});
