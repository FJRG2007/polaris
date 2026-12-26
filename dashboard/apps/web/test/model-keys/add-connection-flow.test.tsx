// @vitest-environment jsdom
/**
 * The AI keys screen's one way in: Add connection lists a provider's plan and key
 * together, and the way picked opens the dialog that already handled it.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProviderRow } from "@/lib/agents/model-key-providers";
import type { ProviderReader } from "@/components/model-keys/provider-select";
import { forgetProviderPages } from "@/components/model-keys/add-connection";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// Handed in by the page, as each screen hands in its own owner's actions.
const LOGINS = {
    finishGitlabLoginAction: vi.fn(),
    goUsageAction: async () => [],
    pollProviderLoginAction: vi.fn(),
    startProviderLoginAction: vi.fn(async () => new Promise(() => undefined))
} as never;
const CLOUDS = {} as never;

const { ModelKeysView } = await import("@/components/model-keys/model-keys-view");
const { ConnectionHub } = await import("@/components/model-keys/connection-hub");
const { ProviderLogins } = await import("@/components/model-keys/provider-logins");
const { CloudAccounts } = await import("@/components/model-keys/cloud-accounts");

const XAI: ProviderRow = {
    slug: "xai",
    name: "xAI",
    aliases: [],
    apiKeyLabel: "API key",
    apiKeyHelp: null,
    createUrl: null,
    isGateway: false,
    checkable: true,
    freeTier: null
};

const actions = {
    add: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => ({})),
    reorder: vi.fn(async () => ({}))
};

function open(searchProviders: ProviderReader = async () => ({ items: [XAI], next: null })) {
    render(
        <MessagesWrapper>
            <ConnectionHub>
                <ProviderLogins actions={LOGINS} />
                <CloudAccounts actions={CLOUDS} />
                <ModelKeysView
                    providers={[XAI]}
                    searchProviders={searchProviders}
                    keys={[]}
                    actions={actions}
                    copy={{ title: "Connections", hint: "", empty: "None", adding: "" }}
                />
            </ConnectionHub>
        </MessagesWrapper>
    );
}

afterEach(() => {
    cleanup();
    forgetProviderPages();
});

describe("Add connection", () => {
    it("replaces the sign-in and cloud cards with one button", () => {
        open();
        expect(screen.queryByText("Sign in with a subscription")).toBeNull();
        expect(screen.queryByText("Cloud accounts")).toBeNull();
        expect(screen.getByRole("button", { name: "Add connection" })).toBeTruthy();
    });

    it("offers xAI's plan and key together, and opens the key dialog on xAI", async () => {
        open();
        fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
        fireEvent.click(await screen.findByRole("button", { name: /xAI/ }));

        expect(await screen.findByText("Sign in with SuperGrok")).toBeTruthy();
        fireEvent.click(screen.getByText("xAI API key"));
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));

        expect(screen.queryByText("Connect xAI")).toBeNull();
        expect(await screen.findAllByText(/xAI/)).not.toHaveLength(0);
        expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("shows what was picked with a way back, then opens its only way in", async () => {
        open();
        fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
        fireEvent.click(await screen.findByRole("button", { name: /Amazon Bedrock/ }));
        fireEvent.click(screen.getByRole("button", { name: "Change" }));
        fireEvent.click(await screen.findByRole("button", { name: /Amazon Bedrock/ }));
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(await screen.findByText("Add Amazon Bedrock")).toBeTruthy();
        expect(screen.getByText("Access key ID", { exact: false })).toBeTruthy();
    });

    it("paints the plans and clouds before the provider catalog answers", () => {
        open(() => new Promise(() => undefined));
        fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
        expect(screen.getByRole("button", { name: /Amazon Bedrock/ })).toBeTruthy();
        expect(screen.getByLabelText("Loading providers...")).toBeTruthy();
    });

    it("asks the server once typing settles, not once per keystroke", async () => {
        vi.useFakeTimers();
        try {
            const read = vi.fn<ProviderReader>(async () => ({ items: [XAI], next: null }));
            open(read);
            fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(300);
            });
            read.mockClear();
            const field = screen.getByRole("searchbox", { name: "Search providers, clouds and agents" });
            for (const text of ["g", "gr", "gro", "grok"]) fireEvent.change(field, { target: { value: text } });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(300);
            });
            expect(read).toHaveBeenCalledTimes(1);
            expect(read.mock.calls[0]![0]).toMatchObject({ query: "grok" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps the entry a search found once the catalog files it under its maker", async () => {
        const openai = { ...XAI, slug: "openai", name: "OpenAI", aliases: ["ChatGPT"] };
        let answer: (page: { items: ProviderRow[]; next: null }) => void = () => undefined;
        const read = vi.fn<ProviderReader>(
            () => new Promise((resolve) => (answer = resolve as typeof answer))
        );
        render(
            <MessagesWrapper>
                <ConnectionHub>
                    <ModelKeysView
                        providers={[XAI]}
                        searchProviders={read}
                        keys={[]}
                        actions={actions}
                        connectOptions={[
                            {
                                method: "account",
                                slug: "signin-codex-chatgpt-auth",
                                name: "ChatGPT plan",
                                vendor: "OpenAI"
                            }
                        ]}
                        copy={{ title: "Connections", hint: "", empty: "None", adding: "" }}
                    />
                </ConnectionHub>
            </MessagesWrapper>
        );
        fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
        fireEvent.change(
            screen.getByRole("searchbox", { name: "Search providers, clouds and agents" }),
            { target: { value: "chatgpt" } }
        );
        const entry = () => screen.getByRole("button", { name: /^ChatGPT plan/ });
        expect(entry()).toBeTruthy();
        await vi.waitFor(() =>
            expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ query: "chatgpt" })
        );
        await act(async () => answer({ items: [openai], next: null }));
        // One entry, still under the searched name, with the key listed in it.
        expect(entry().textContent).toContain("OpenAI");
        expect(screen.queryByRole("button", { name: /^OpenAI/ })).toBeNull();
    });

    it("narrows the catalog to a category", () => {
        open(() => new Promise(() => undefined));
        fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
        fireEvent.click(screen.getByRole("radio", { name: "Clouds" }));
        expect(screen.getByRole("button", { name: /Amazon Bedrock/ })).toBeTruthy();
        expect(screen.queryByRole("button", { name: /SuperGrok|^xAI/ })).toBeNull();
    });

});

describe("One connections table", () => {
    const CURSOR = {
        env: "CURSOR_HOME_LOGIN",
        slug: "cursor-home-login",
        label: "Cursor",
        url: "",
        howto: null,
        subscription: true,
        file: null,
        onScreen: false,
        serves: [{ id: "cursor", label: "Cursor" }],
        home: true,
        signout: true
    };
    const key = (id: string, name: string) => ({
        id,
        provider: "xai",
        name,
        keyHint: "...abcd",
        enabled: true,
        expiresAt: null,
        lastUsedAt: null,
        limits: null,
        config: {}
    });

    function draw(connected: string[] = [CURSOR.env]) {
        render(
            <MessagesWrapper>
                <ModelKeysView
                    providers={[XAI]}
                    keys={
                        [
                            key("a", "First"),
                            key("b", "Second"),
                            // An agent signed in on the machine is a row like any
                            // other, marked by its config (`machine-login-config`).
                            ...(connected.includes(CURSOR.env)
                                ? [{ ...key("c", "Cursor"), provider: CURSOR.slug, config: { machineLogin: CURSOR.env } }]
                                : [])
                        ] as never
                    }
                    actions={actions}
                    copy={{ title: "Connections", hint: "", empty: "None", adding: "" }}
                    assist={{ signins: [CURSOR], connected, actions: { status: async () => ({ statuses: {} }) } } as never}
                    deployment={{ rows: [{ slug: "groq", name: "Groq", yours: false }] }}
                />
            </MessagesWrapper>
        );
    }

    it("lists agent sign-ins and the deployment's keys as rows of the table", () => {
        draw();
        expect(screen.queryByText("These agents keep their own sign-in on the machine your sessions use.")).toBeNull();
        const rows = screen.getAllByRole("row");
        const text = rows.map((row) => row.textContent ?? "");
        expect(text.findIndex((one) => one.includes("Cursor"))).toBeGreaterThan(text.findIndex((one) => one.includes("Second")));
        expect(text.at(-1)).toContain("Groq");
        expect(text.at(-1)).toContain("Available to you");
    });

    it("leaves out an agent nobody connected; Add connection offers it", () => {
        draw([]);
        expect(screen.getAllByRole("row").some((row) => (row.textContent ?? "").includes("Cursor"))).toBe(false);
        expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    });

    it("shows a new name as soon as a rename-only save is taken", async () => {
        actions.update.mockClear();
        draw([]);
        fireEvent.click(screen.getByRole("button", { name: "Edit First" }));
        fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "ChatGPT-Admin" } });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Save" }));
        });
        expect(actions.update).toHaveBeenCalledWith({
            id: "a",
            name: "ChatGPT-Admin",
            expiresAt: null
        });
        // The screen's own re-read has not answered (the router is a stub).
        expect(screen.getByRole("button", { name: "Edit ChatGPT-Admin" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Edit First" })).toBeNull();
    });

    it("turns moving off while another sort is active, and says why", () => {
        draw();
        expect(screen.queryByText("Sorted by another column. Sort by order to move connections.")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Name" }));
        expect(screen.getByText("Sorted by another column. Sort by order to move connections.")).toBeTruthy();
        expect(screen.getAllByRole("row").some((row) => row.getAttribute("draggable") === "true")).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Sort by order" }));
        expect(screen.getAllByRole("row").some((row) => row.getAttribute("draggable") === "true")).toBe(true);
    });
});
