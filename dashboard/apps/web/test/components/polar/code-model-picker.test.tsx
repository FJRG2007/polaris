// @vitest-environment jsdom

/**
 * Code's one picker: sources as groups with their models, no tool named
 * anywhere, a pick reported as a source and model, and the groups moved with
 * the keyboard's up and down buttons, saved on the server.
 */

import { MessagesWrapper } from "../../setup/i18n";
import userEvent from "@testing-library/user-event";
import { CodeModelPicker } from "@/components/polar/code-model-picker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { resetPickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import {
    codeSourcesFor,
    polarSourcesFor,
    resolveCodeEngine
} from "@/lib/polar/agents/code-sources";

const PLAN = "0190c6a0-0000-7000-8000-0000000000a1";
const sources = [
    ...codeSourcesFor(
        [
            {
                key: `claude:${PLAN}`,
                cli: "claude",
                readiness: "ready",
                accountId: PLAN,
                account: "me@example.test",
                mine: true,
                machine: false,
                apiKey: false,
                env: "CLAUDE_CODE_OAUTH_TOKEN"
            }
        ],
        [{ provider: "anthropic", model: "claude-opus-4-1", name: "Claude Opus 4.1" }]
    ),
    ...polarSourcesFor(
        [
            {
                provider: "openrouter",
                name: "OpenRouter",
                payers: ["own"],
                models: [
                    { provider: "openrouter", model: "anthropic/claude-opus", name: "Claude Opus" }
                ]
            }
        ],
        []
    )
];

const puts: unknown[] = [];
let refuse = false;

beforeEach(() => {
    resetPickerPrefs();
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
        clear: () => kept.clear()
    });
    puts.length = 0;
    refuse = false;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method === "PUT") {
                puts.push(JSON.parse(String(init.body)));
                return new Response("{}", { status: refuse ? 500 : 200 });
            }
            return new Response(
                JSON.stringify({
                    order: [],
                    recent: [
                        {
                            source: `account:${PLAN}`,
                            provider: "anthropic",
                            model: "claude-opus-4-1"
                        }
                    ]
                }),
                { status: 200 }
            );
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("Code's model picker", () => {
    it("lists sources and their models, names no tool, and sends the resolved engine", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(
            <CodeModelPicker
                sources={sources}
                value={null}
                onChange={onChange}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        const menu = await screen.findByRole("menu");
        expect(menu.textContent).toContain("Claude subscription");
        expect(menu.textContent).toContain("me@example.test");
        expect(menu.textContent).toContain("OpenRouter");
        expect(menu.textContent).toContain("Automatic");
        expect(menu.textContent).not.toMatch(/Claude Code|OpenCode|Codex/);
        await waitFor(() => expect(menu.textContent).toContain("Recent"));
        const rows = screen.getAllByRole("menuitem", { name: /Claude Opus 4\.1/ });
        await user.click(rows[rows.length - 1]!);
        const pick = onChange.mock.calls[0]![0];
        expect(pick).toEqual({
            source: `account:${PLAN}`,
            provider: "anthropic",
            model: "claude-opus-4-1"
        });
        const source = sources.find((entry) => entry.key === pick.source)!;
        expect(resolveCodeEngine(source, pick, { needsSession: true })).toEqual({
            cli: "claude",
            accountId: PLAN,
            useMachineLogin: false,
            modelChoice: { provider: "anthropic", model: "claude-opus-4-1", payer: null }
        });
    });

    it("moves a group with the keyboard's buttons, saves it, and puts it back when refused", async () => {
        const user = userEvent.setup();
        render(
            <CodeModelPicker
                sources={sources}
                value={null}
                onChange={() => undefined}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.click(await screen.findByRole("menuitem", { name: "Order providers" }));
        await user.click(screen.getByRole("button", { name: "Move OpenRouter up" }));
        expect(puts).toEqual([{ order: ["polar:openrouter", `account:${PLAN}`] }]);
        const items = () => screen.getAllByRole("listitem").map((item) => item.textContent ?? "");
        expect(items()[0]).toContain("OpenRouter");
        refuse = true;
        await user.click(screen.getByRole("button", { name: "Move OpenRouter down" }));
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toContain("Couldn't save the order")
        );
        expect(items()[0]).toContain("OpenRouter");
    });

    it("takes a model id typed by hand for a tool that takes one, never for Polar's own providers", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(
            <CodeModelPicker
                sources={sources}
                value={null}
                onChange={onChange}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.type(await screen.findByPlaceholderText("Find a model"), "claude-next-9");
        const typed = await screen.findAllByRole("menuitem", { name: /Use claude-next-9/ });
        expect(typed).toHaveLength(1);
        expect(screen.queryByText("No models match")).toBeNull();
        await user.click(typed[0]!);
        expect(onChange).toHaveBeenCalledWith({
            source: `account:${PLAN}`,
            provider: "anthropic",
            model: "claude-next-9"
        });
    });

    it("offers a typed id once per connection, named with its owner, and on an API key that takes one", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        // The reported menu: a Claude subscription linked to the account and
        // the same vendor signed in on this machine, a ChatGPT and a Google
        // sign-in on this machine, and a Venice key - which was left out.
        const owned = [
            ...codeSourcesFor(
                [
                    {
                        key: `claude:${PLAN}`,
                        cli: "claude",
                        readiness: "ready",
                        accountId: PLAN,
                        account: "me@example.test",
                        mine: true,
                        machine: false,
                        apiKey: false,
                        env: "CLAUDE_CODE_OAUTH_TOKEN"
                    },
                    {
                        key: "claude:machine",
                        cli: "claude",
                        readiness: "unknown",
                        accountId: null,
                        account: null,
                        mine: null,
                        machine: true,
                        apiKey: false
                    },
                    {
                        key: "codex:machine",
                        cli: "codex",
                        readiness: "unknown",
                        accountId: null,
                        account: null,
                        mine: null,
                        machine: true,
                        apiKey: false
                    },
                    {
                        key: "gemini:machine",
                        cli: "gemini",
                        readiness: "unknown",
                        accountId: null,
                        account: null,
                        mine: null,
                        machine: true,
                        apiKey: false
                    }
                ],
                [{ provider: "anthropic", model: "claude-opus-4-1", name: "Claude Opus 4.1" }]
            ),
            ...polarSourcesFor(
                [
                    {
                        provider: "venice",
                        name: "Venice AI",
                        payers: ["own"],
                        typedModels: true,
                        models: [{ provider: "venice", model: "zai-org-glm-5", name: "GLM 5" }]
                    },
                    {
                        provider: "claude-subscription",
                        name: "Claude (your subscription)",
                        payers: ["own"],
                        models: [
                            { provider: "claude-subscription", model: "opus", name: "Claude Opus" }
                        ]
                    }
                ],
                []
            )
        ];
        render(
            <CodeModelPicker
                sources={owned}
                value={null}
                onChange={onChange}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        expect((await screen.findByRole("menu")).textContent).toContain("Venice AI");
        await user.type(await screen.findByPlaceholderText("Find a model"), "fe3yhr3y4y");
        const typed = await screen.findAllByRole("menuitem", { name: /Use fe3yhr3y4y/ });
        const labels = typed.map((row) => row.textContent ?? "");
        expect(new Set(labels).size).toBe(labels.length);
        expect(labels.filter((label) => label.includes("Claude subscription"))).toEqual([
            expect.stringContaining("me@example.test"),
            expect.stringContaining("This machine's sign-in")
        ]);
        expect(labels.some((label) => label.includes("Venice AI"))).toBe(true);
        // The subscription Polar runs on a computer takes only its own aliases.
        expect(labels.some((label) => label.includes("your subscription"))).toBe(false);
        await user.click(typed.find((row) => row.textContent?.includes("Venice AI"))!);
        expect(onChange).toHaveBeenCalledWith({
            source: "polar:venice",
            provider: "venice",
            model: "fe3yhr3y4y"
        });
    });

    it("ranks the maker's own source first for a family, even when an aggregator is ordered above it", async () => {
        const user = userEvent.setup();
        const aggregatorFirst = [sources[1]!, sources[0]!];
        render(
            <CodeModelPicker
                sources={aggregatorFirst}
                value={null}
                onChange={() => undefined}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.type(await screen.findByPlaceholderText("Find a model"), "claude");
        const menu = await screen.findByRole("menu");
        const order = Array.from(menu.querySelectorAll("[data-source]")).map((group) =>
            group.getAttribute("data-source")
        );
        expect(order.indexOf(`account:${PLAN}`)).toBeGreaterThanOrEqual(0);
        expect(order.indexOf(`account:${PLAN}`)).toBeLessThan(order.indexOf("polar:openrouter"));
    });

    it("draws a logo or a monogram on every model row, an aggregator's included", async () => {
        const user = userEvent.setup();
        render(
            <CodeModelPicker
                sources={sources}
                value={null}
                onChange={() => undefined}
                automatic
                disabled={false}
            />,
            {
                wrapper: MessagesWrapper
            }
        );
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.type(await screen.findByPlaceholderText("Find a model"), "claude");
        const rows = await screen.findAllByRole("menuitem", { name: /Claude Opus/ });
        expect(rows.length).toBeGreaterThanOrEqual(2);
        for (const row of rows)
            expect(row.querySelector("svg, img, [data-monogram]")).not.toBeNull();
    });

    it("chooses the effort inside the same menu, with no button of its own", async () => {
        const user = userEvent.setup();
        const onEffort = vi.fn();
        const effort = {
            levels: ["low", "medium", "high", "max"],
            value: "medium",
            onChange: onEffort,
            labelOf: (level: string) => level.toUpperCase()
        };
        render(
            <CodeModelPicker
                sources={sources}
                value={null}
                onChange={() => undefined}
                automatic
                disabled={false}
                effort={effort}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByRole("button", { name: /Effort/ })).toBeNull();
        await user.click(screen.getByRole("button", { name: /Model/ }));
        await user.click(await screen.findByRole("menuitem", { name: /Effort/ }));
        expect(screen.getByRole("menu").textContent).toContain("Higher effort");
        const steps = screen.getAllByRole("menuitemradio");
        expect(steps.map((step) => step.getAttribute("aria-checked"))).toEqual([
            "false",
            "true",
            "false",
            "false"
        ]);
        await user.click(screen.getByRole("menuitemradio", { name: /HIGH/ }));
        expect(onEffort).toHaveBeenCalledWith("high");
    });
});
