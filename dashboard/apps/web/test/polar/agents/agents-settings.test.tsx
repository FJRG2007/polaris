// @vitest-environment jsdom
/**
 * The Agents settings: Save stays off until the agent has a name and
 * instructions, saves what was picked, and every agent starts its own chat.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const saved: unknown[] = [];
const savedDefaults: unknown[] = [];

// The instructions are the shared rich editor, whose surface jsdom cannot type
// into; a textarea under the same name stands in for it, Markdown in and out.
vi.mock("@/components/rich-text/markdown-document-field", () => ({
    MarkdownDocumentField: (props: {
        value: string;
        ariaLabel: string;
        onChange: (next: string) => void;
    }) => (
        <textarea
            aria-label={props.ariaLabel}
            value={props.value}
            onChange={(event) => props.onChange(event.target.value)}
        />
    )
}));
vi.mock("@/app/(app)/polar/settings/agents-actions", () => ({
    saveAgentAction: async (input: { agent: Record<string, unknown> }) => {
        saved.push(input);
        return { ok: true, value: { id: "0190c6a0-0000-7000-8000-0000000000b1", ...input.agent } };
    },
    deleteAgentAction: async () => ({ ok: true, value: null }),
    saveAgentDefaultAction: async (input: Record<string, unknown>) => {
        savedDefaults.push(input);
        return { ok: true, value: input };
    }
}));

const { PolarAgents, agentChatHref } = await import("@/app/(app)/polar/settings/polar-agents");

// What jsdom does not implement and the pickers call on the way open.
Object.assign(Element.prototype, {
    hasPointerCapture: () => false,
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    scrollIntoView: () => undefined
});

afterEach(cleanup);

describe("the Agents settings", () => {
    it("saves a new agent only once it has a name and instructions", async () => {
        render(
            <PolarAgents
                part="agents"
                initial={[]}
                defaults={[]}
                readOnly={false}
                picks={{ skills: ["pdf"], connectors: [], models: [], engines: [] }}
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
        const save = screen.getByRole("button", { name: "Save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Sales" } });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.change(screen.getByLabelText("Instructions"), {
            target: { value: "Qualify leads." }
        });
        fireEvent.click(screen.getByLabelText("pdf"));
        expect(save.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(save);
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toMatchObject({
            id: null,
            agent: { name: "Sales", instructions: "Qualify leads.", skills: ["pdf"], choice: null }
        });
        expect(await screen.findByRole("link", { name: "Chat" })).toBeTruthy();
    });

    it("starts a chat with the agent", () => {
        expect(agentChatHref("abc")).toBe("/polar?new=1&agent=abc");
    });

    it("sets the account and the models of an agent that comes with Polaris", async () => {
        render(
            <PolarAgents
                part="tools"
                initial={[]}
                defaults={[]}
                readOnly={false}
                picks={{ skills: [], connectors: [], models: [], engines: [CLAUDE] }}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByText("Polar")).toBeTruthy();
        expect(screen.getByText("First that works - Any model")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Edit Claude Code" }));
        const save = screen.getByRole("button", { name: "Save" });
        // Nothing changed yet.
        expect(save.getAttribute("aria-disabled")).toBe("true");
        await choose("Account", "work@example.com");
        await pickModel("Claude Opus");
        await pickModel("Claude Sonnet");
        expect(screen.getByText("Preferred")).toBeTruthy();
        // Sonnet first.
        fireEvent.click(screen.getAllByRole("button", { name: "Move up" })[1] as HTMLElement);
        fireEvent.click(save);
        await waitFor(() => expect(savedDefaults).toHaveLength(1));
        expect(savedDefaults[0]).toEqual({
            engine: "claude",
            account: ACCOUNT,
            models: [
                { provider: "anthropic", model: "claude-sonnet" },
                { provider: "anthropic", model: "claude-opus" }
            ],
            modelPolicy: "preferred"
        });
        expect(await screen.findByText("work@example.com - Claude Sonnet +1")).toBeTruthy();
    });

    it("runs one of the person's own agents on a coding tool, without Polar's skills", async () => {
        saved.length = 0;
        render(
            <PolarAgents
                part="agents"
                initial={[]}
                defaults={[]}
                readOnly={false}
                picks={{ skills: ["pdf"], connectors: [], models: [], engines: [CLAUDE] }}
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
        fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Reviewer" } });
        fireEvent.change(screen.getByLabelText("Instructions"), {
            target: { value: "Review the diff." }
        });
        expect(screen.getByLabelText("pdf")).toBeTruthy();
        // Where it works is optional: a new agent is on Polar until asked.
        expect(screen.queryByRole("button", { name: "Works in" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Use it in Code with a coding tool" }));
        await chooseSearched("Works in", "Claude Code");
        // Skills are Polar's; a tool works on its own.
        expect(screen.queryByLabelText("pdf")).toBeNull();
        await pickModel("Claude Opus");
        fireEvent.click(screen.getByRole("switch", { name: "Only these models" }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toMatchObject({
            agent: {
                name: "Reviewer",
                engine: "claude",
                account: null,
                models: [{ provider: "anthropic", model: "claude-opus" }],
                modelPolicy: "required"
            }
        });
        // It starts a Code task, not a chat.
        const start = await screen.findByRole("link", { name: "New task" });
        expect(start.getAttribute("href")).toBe("/polar?session=new");
    });
});

describe("where each half lives", () => {
    it("shows only the person's agents on Agents, and the tools only under Coding tools", () => {
        const picks = { skills: [], connectors: [], models: [], engines: [CLAUDE] };
        const agents = render(
            <PolarAgents part="agents" initial={[]} defaults={[]} readOnly={false} picks={picks} />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByText("Polar and coding tools")).toBeNull();
        expect(screen.getByRole("button", { name: "Create agent" })).toBeTruthy();
        agents.unmount();
        render(
            <PolarAgents part="tools" initial={[]} defaults={[]} readOnly={false} picks={picks} />,
            {
                wrapper: MessagesWrapper
            }
        );
        expect(screen.getByText("Polar and coding tools")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Create agent" })).toBeNull();
    });
});

describe("the included tools", () => {
    it("draws every tool with its logo and folds the long list", () => {
        const tools = ["amp", "droid", "aider", "crush", "goose", "cline"].map((engine) => ({
            ...CLAUDE,
            engine,
            name: `Tool ${engine}`
        }));
        const { container } = render(
            <PolarAgents
                part="tools"
                initial={[]}
                defaults={[]}
                readOnly={false}
                picks={{ skills: [], connectors: [], models: [], engines: [CLAUDE, ...tools] }}
            />,
            { wrapper: MessagesWrapper }
        );
        // Polar and the first four; the rest wait behind "Show all".
        expect(screen.getByText("Tool amp")).toBeTruthy();
        expect(screen.queryByText("Tool cline")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
        expect(screen.getByText("Tool cline")).toBeTruthy();
        const images = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
        expect(images).toContain("/logos/amp.svg");
        expect(images).toContain("/logos/factory-droid.svg");
    });

    it("leaves a stored coding tool where it is and shows it", () => {
        render(
            <PolarAgents
                part="agents"
                initial={[
                    {
                        id: "0190c6a0-0000-7000-8000-0000000000c1",
                        name: "Reviewer",
                        description: "",
                        instructions: "Review.",
                        engine: "claude",
                        account: null,
                        models: [],
                        modelPolicy: "preferred",
                        web: false,
                        skills: [],
                        connectorIds: [],
                        choice: null
                    } as never
                ]}
                defaults={[]}
                readOnly={false}
                picks={{ skills: [], connectors: [], models: [], engines: [CLAUDE] }}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByText(/In Code with Claude Code/)).toBeTruthy();
        fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
        expect(screen.getByRole("button", { name: "Works in" })).toBeTruthy();
    });
});

const ACCOUNT = "0190c6a0-0000-7000-8000-0000000000a1";

const CLAUDE = {
    engine: "claude",
    name: "Claude Code",
    modelSource: "own" as const,
    accounts: [
        {
            key: "claude:machine",
            kind: "machine" as const,
            label: null,
            accountId: null,
            machine: true,
            mine: null,
            readiness: "ready" as const
        },
        {
            key: `claude:${ACCOUNT}`,
            kind: "subscription" as const,
            label: "work@example.com",
            accountId: ACCOUNT,
            machine: false,
            mine: true,
            readiness: "ready" as const
        }
    ],
    catalogue: [
        { provider: "anthropic", model: "claude-opus", name: "Claude Opus" },
        { provider: "anthropic", model: "claude-sonnet", name: "Claude Sonnet" }
    ]
};

/** Adds a model through Polar's shared model picker, which opens a menu
 *  grouped by provider rather than a plain select. */
async function pickModel(name: string) {
    const trigger = screen.getByRole("button", { name: "Add a model" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(name) }));
}

/** Picks an option of the searchable select a label names (the tools, listed with their logos). */
async function chooseSearched(label: string, option: string) {
    fireEvent.keyDown(screen.getByRole("button", { name: label }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(option) }));
}

/** Picks an option of the select a label names. */
async function choose(label: string, option: string) {
    fireEvent.click(screen.getByRole("combobox", { name: label }));
    fireEvent.click(await screen.findByRole("option", { name: option }));
}
