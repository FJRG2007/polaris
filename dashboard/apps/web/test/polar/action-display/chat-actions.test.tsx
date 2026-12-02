// @vitest-environment jsdom
/**
 * Polar's chat draws its steps with the shared action display: subagents
 * started side by side read as one "Running 2 subagents" line that opens to
 * their cards, a command on a server shows its exit code and its errors apart,
 * and a failed call stays in view, opened.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { forgetOpened } from "@/components/polar/actions/action-group";

type Part = Record<string, unknown> & { type: string };
const chat = {
    status: "ready" as "ready" | "streaming",
    messages: [] as Array<{ id: string; role: string; parts: Part[]; metadata?: unknown }>
};

vi.mock("@ai-sdk/react", () => ({
    useChat: () => ({
        status: chat.status,
        messages: chat.messages,
        error: undefined,
        sendMessage: async () => undefined,
        stop: async () => undefined,
        setMessages: () => undefined,
        regenerate: async () => undefined,
        addToolApprovalResponse: async () => undefined
    })
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/tasks",
    useRouter: () => ({ push: () => undefined })
}));

const TOOLS = {
    list_deployments: { title: "List deployments", writes: false, destructive: false },
    delete_task: { title: "Delete task", writes: true, destructive: true }
};

function answer(parts: Part[]) {
    chat.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Audit it" }] },
        { id: "a1", role: "assistant", parts, metadata: {} }
    ];
}

beforeEach(() => {
    forgetOpened();
    chat.status = "ready";
    chat.messages = [];
    try {
        window.sessionStorage.clear();
        window.localStorage.clear();
    } catch {
        // No storage in this environment.
    }
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
            url === "/api/polar/models"
                ? Response.json({ providers: [], tools: TOOLS, isAdmin: false })
                : Response.json({})
        )
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const { PolarChat } = await import("@/components/polar/polar-panel");

const mount = () => render(<PolarChat />, { wrapper: MessagesWrapper });

const task = (id: string, description: string): Part => ({
    type: "tool-polar_task",
    toolCallId: id,
    state: "input-available",
    input: { description, prompt: "Look closely." }
});

describe("the chat's steps", () => {
    it("folds subagents started side by side into one line that opens to their cards", async () => {
        chat.status = "streaming";
        answer([task("t1", "Audit routes"), { type: "step-start" }, task("t2", "Audit tests")]);
        mount();
        const line = await screen.findByRole("button", { name: /Running 2 subagents/ });
        // Open while they run.
        expect(line.getAttribute("aria-expanded")).toBe("true");
        fireEvent.click(line);
        expect(line.getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps one subagent a card of its own", async () => {
        answer([task("t1", "Audit routes"), { type: "text", text: "Started." }]);
        mount();
        await screen.findByText("Started.");
        expect(screen.queryByRole("button", { name: /subagents/ })).toBeNull();
    });

    it("shows a failed call opened, with what went wrong", async () => {
        answer([
            {
                type: "tool-list_deployments",
                toolCallId: "c2",
                state: "output-error",
                input: {},
                errorText: "The host did not answer"
            },
            { type: "text", text: "I could not reach one host." }
        ]);
        mount();
        expect(await screen.findByText("The host did not answer")).toBeTruthy();
        expect(screen.getByRole("button", { name: /List deployments/ }).getAttribute("aria-expanded")).toBe("true");
    });
});
