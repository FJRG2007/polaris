// @vitest-environment jsdom
/**
 * Add connection's Custom choice, through the screen: offered only where the
 * flow is mounted (for administrators), the address typed in the search
 * carried into it, what the look found filled into the form, and the key
 * dialog opened on the provider once it is saved. And OpenCode's two plans as
 * one entry with two ways in.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderRow } from "@/lib/agents/model-key-providers";
import { forgetProviderPages } from "@/components/model-keys/add-connection";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const discover = vi.fn();
const add = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_polar/providers/actions", () => ({
    discoverCustomProviderAction: discover,
    addCustomProviderAction: add
}));

const { ModelKeysView } = await import("@/components/model-keys/model-keys-view");
const { ConnectionHub } = await import("@/components/model-keys/connection-hub");
const { ProviderLogins } = await import("@/components/model-keys/provider-logins");
const { CustomProviderConnect } = await import("@/components/model-keys/custom-provider-connect");

const LOGINS = {
    finishGitlabLoginAction: vi.fn(),
    goUsageAction: async () => [],
    pollProviderLoginAction: vi.fn(),
    startProviderLoginAction: vi.fn(async () => new Promise(() => undefined))
} as never;

function row(slug: string, name: string): ProviderRow {
    return {
        slug,
        name,
        aliases: [],
        apiKeyLabel: null,
        apiKeyHelp: null,
        createUrl: null,
        isGateway: false,
        checkable: false,
        freeTier: null
    };
}

const actions = {
    add: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => ({})),
    reorder: vi.fn(async () => ({}))
};

function open(admin: boolean, providers: ProviderRow[] = [], listed: string[] = []) {
    render(
        <MessagesWrapper>
            <ConnectionHub>
                <ProviderLogins actions={LOGINS} />
                {admin ? <CustomProviderConnect listed={listed} /> : null}
                <ModelKeysView
                    providers={providers}
                    searchProviders={async () => ({ items: providers, next: null })}
                    keys={[]}
                    actions={actions}
                    copy={{ title: "Connections", hint: "", empty: "None", adding: "" }}
                />
            </ConnectionHub>
        </MessagesWrapper>
    );
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
}

afterEach(() => {
    cleanup();
    forgetProviderPages();
    discover.mockReset();
    add.mockReset();
});

describe("Custom provider in Add connection", () => {
    it("is not offered to somebody who cannot add providers", async () => {
        open(false);
        await screen.findByRole("button", { name: /OpenCode/ });
        expect(screen.queryByRole("button", { name: /Custom provider/ })).toBeNull();
    });

    it("carries a typed address into the look, fills the form from it, and opens the key dialog after saving", async () => {
        discover.mockResolvedValue({
            ok: true,
            baseUrl: "https://api.acme.example/v1",
            discovery: {
                state: "found",
                format: "openai",
                wire: "openai",
                baseUrl: "https://api.acme.example/v1",
                modelsUrl: "https://api.acme.example/v1/models",
                auth: "bearer",
                oauth: null,
                keyAccepted: false,
                keyRefused: false,
                modelCount: 2,
                models: ["acme-large", "acme-small"],
                probes: 2
            }
        });
        add.mockResolvedValue({
            ok: true,
            provider: {
                slug: "acme",
                name: "Acme",
                baseUrl: "https://api.acme.example/v1",
                wire: "openai",
                envVar: "ACME_API_KEY",
                defaultModel: "acme-large",
                keys: 0
            },
            row: row("acme", "Acme")
        });
        open(true);
        const search = screen.getByRole("searchbox", {
            name: "Search providers, clouds and agents"
        });
        fireEvent.change(search, { target: { value: "api.acme.example/v1" } });
        fireEvent.click(await screen.findByRole("button", { name: /Custom provider/ }));

        expect(await screen.findByText("Add a provider")).toBeTruthy();
        expect((screen.getByRole("textbox", { name: /Address/ }) as HTMLInputElement).value).toBe(
            "https://api.acme.example/v1"
        );
        fireEvent.click(screen.getByRole("button", { name: /Find it/ }));

        expect(await screen.findByText("Found it")).toBeTruthy();
        expect(screen.getByText("OpenAI-compatible API")).toBeTruthy();
        expect(screen.getByText("Key sent as a Bearer token")).toBeTruthy();
        expect(screen.getByText("2 models listed")).toBeTruthy();
        expect(discover).toHaveBeenCalledWith({
            baseUrl: "https://api.acme.example/v1",
            key: undefined
        });
        expect((screen.getByRole("textbox", { name: /^Name/ }) as HTMLInputElement).value).toBe(
            "Acme"
        );
        expect(
            (screen.getByRole("combobox", { name: /Default model/ }) as HTMLInputElement).value
        ).toBe("acme-large");

        fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
        await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
        expect(add.mock.calls[0]![0]).toMatchObject({
            name: "Acme",
            envVar: "ACME_API_KEY",
            wire: "openai",
            probe: "https://api.acme.example/v1/models"
        });
        await waitFor(() => expect(screen.queryByText("Add a provider")).toBeNull());
        // The key dialog, on the provider just added.
        expect(await screen.findByRole("dialog")).toBeTruthy();
        expect(screen.getAllByText(/Acme/).length).toBeGreaterThan(0);
    });

    it("reopens the form with the reason when the save is refused", async () => {
        add.mockResolvedValue({ ok: false, reason: "envTaken" });
        open(true);
        fireEvent.click(await screen.findByRole("button", { name: /Custom provider/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Fill in by hand" }));
        const type = (name: RegExp, value: string) =>
            fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
        type(/^Name/, "Acme");
        type(/Base URL/, "api.acme.example/v1");
        type(/Key variable/, "ACME_API_KEY");
        type(/Default model/, "acme-large");
        fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
        expect(
            await screen.findByText("Another provider already reads this variable.")
        ).toBeTruthy();
        expect((screen.getByRole("textbox", { name: /^Name/ }) as HTMLInputElement).value).toBe(
            "Acme"
        );
    });
});

describe("Custom provider repeats", () => {
    it("refuses a provider already added while its name is typed", async () => {
        open(true, [], ["acme"]);
        fireEvent.click(await screen.findByRole("button", { name: /Custom provider/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Fill in by hand" }));
        const type = (name: RegExp, value: string) =>
            fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
        type(/^Name/, "Acme");
        type(/Base URL/, "api.acme.example/v1");
        type(/Key variable/, "ACME_API_KEY");
        type(/Default model/, "acme-large");
        expect(
            screen.getByRole("button", { name: "Add provider" }).getAttribute("aria-disabled")
        ).toBe("true");
        fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
        expect(add).not.toHaveBeenCalled();
    });

    it("says the key is saved next only where a key step follows", async () => {
        open(true);
        fireEvent.click(await screen.findByRole("button", { name: /Custom provider/ }));
        expect(await screen.findByText(/You save the key next/)).toBeTruthy();
    });
});

describe("OpenCode in Add connection", () => {
    it("is one entry whose two plans are its ways in", async () => {
        open(false, [row("opencode", "OpenCode"), row("opencode-go", "OpenCode Go")]);
        const entries = await screen.findAllByRole("button", { name: /OpenCode/ });
        expect(entries).toHaveLength(1);
        fireEvent.click(entries[0]!);
        expect(await screen.findByText("Sign in with OpenCode Zen")).toBeTruthy();
        expect(screen.getByText("Sign in with OpenCode Go")).toBeTruthy();
    });
});
