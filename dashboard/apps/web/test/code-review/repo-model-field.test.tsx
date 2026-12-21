// @vitest-environment jsdom

/**
 * A repository's model is chosen in Polar Code's own picker, not typed: every
 * connected source is listed, a plan a repository run cannot use is grayed with
 * the reason and cannot be picked, Automatic is the default and stores its word,
 * and a key's model stores the `provider/model` a run takes.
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

const choices: RepoModelChoices = {
    sources,
    problems: [],
    slugs: { [repoSlugKey("polar:groq", "fixture-small")]: "groq/fixture-small" },
    unavailable: { "account:plan-2": "plan" },
    prefixes: { "polar:groq": "groq" },
    efforts: {},
    names: { "groq/fixture-small": "Fixture Small" }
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

    it("stores a plan's model never, a key's model as its slug, and a typed id under the provider's prefix", () => {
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
    it("lists the plan grayed with why, and a key's model that stores its slug", async () => {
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
        expect(menu.textContent).toMatch(/plan sign-in cannot run a repository/i);

        const plan = screen.getByRole("menuitem", { name: /GPT Fixture Astra/ });
        expect(plan.getAttribute("aria-disabled") ?? plan.getAttribute("data-disabled")).not.toBeNull();
        await user.click(plan);
        expect(onChange).not.toHaveBeenCalled();

        await user.click(screen.getByRole("menuitem", { name: /Fixture Small/ }));
        expect(onChange).toHaveBeenCalledWith("groq/fixture-small");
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
