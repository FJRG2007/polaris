// @vitest-environment jsdom
/** What is typed in an agent's settings is still there after looking at its
 *  activity, and its tab goes with it when it is deleted. */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const agent = {
    id: "a1",
    name: "Sales",
    description: "",
    instructions: "Sell.",
    engine: "polar",
    avatar: "",
    access: "owner",
    state: "idle",
    unread: false,
    web: false,
    alwaysOn: false,
    paused: false,
    pausedReason: null,
    triggers: {},
    limits: {},
    permission: [],
    codeRepoId: null,
    codeMode: "auto",
    delivery: "none",
    webhookPath: null,
    nextRunAt: null,
    checkBackAt: null,
    runs: [],
    approvals: [],
    notes: [],
    grants: []
};
const pane = vi.hoisted(() => ({ gone: vi.fn(), open: vi.fn() }));
vi.mock("@/components/polar/workbench/pane", () => ({ usePolarPane: () => pane }));
vi.mock("@/components/app-url", () => ({ useAppUrl: () => "https://polaris.example" }));

const { AgentPage } = await import("@/components/polar/agents-bench/agent-page");

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
        Response.json(
            init?.method === "GET" ? agent : { ok: true, events: [], repos: [], groups: [] }
        )
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const tab = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
const instructions = () => screen.getByDisplayValue(/^Sell/) as HTMLTextAreaElement;

describe("an agent's page", () => {
    it("keeps unsaved settings while another tab is looked at", async () => {
        render(<AgentPage agentId="a1" />, { wrapper: MessagesWrapper });
        await screen.findByRole("heading", { name: "Sales" });
        tab("Settings");
        fireEvent.change(instructions(), { target: { value: "Sell more." } });
        tab("Activity");
        tab("Settings");
        expect(instructions().value).toBe("Sell more.");
    });

    it("closes its tab once it is deleted", async () => {
        render(<AgentPage agentId="a1" />, { wrapper: MessagesWrapper });
        const more = (await screen.findAllByRole("button")).find(
            (each) => each.getAttribute("aria-haspopup") === "menu"
        )!;
        fireEvent.keyDown(more, { key: "Enter" });
        fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
        const dialog = await screen
            .findByRole("alertdialog")
            .catch(() => screen.findByRole("dialog"));
        const confirm = [...dialog.querySelectorAll("button")].find((each) =>
            /Delete/.test(each.textContent ?? "")
        )!;
        fireEvent.click(confirm);
        await waitFor(() => expect(pane.gone).toHaveBeenCalledOnce());
    });
});
