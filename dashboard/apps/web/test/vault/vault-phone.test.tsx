// @vitest-environment jsdom

/**
 * The vault at a phone's width: a list, an item screen that goes back, and
 * copies that start inside the tap (iOS refuses one that starts later).
 */

import "../setup/layout-box";
import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { phoneRows } from "@/app/(app)/vault/vault-phone";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyItem, type VaultItem } from "@/app/(app)/vault/vault-model";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const copyText = vi.fn(async () => true);
vi.mock("@polaris/ui/clipboard", async (original) => ({
    ...(await original<object>()),
    copyText: (...args: unknown[]) => copyText(...(args as [])),
    writeClipboardText: async (...args: unknown[]) => void (await copyText(...(args as [])))
}));

function login(id: string, name: string, extra: Partial<VaultItem> = {}): VaultItem {
    const item = emptyItem(core.CIPHER_LOGIN);
    return {
        ...item,
        id,
        name,
        login: { ...item.login, username: `${id}@example.com`, password: `secret-${id}` },
        ...extra
    };
}

const stored = [login("a", "Atlas"), login("b", "Bank", { favorite: true })];
const key = {};
const vaultKeys = new Map();
const vaults: never[] = [];
vi.mock("@/app/(app)/vault/vault-session", () => ({
    useVaultSession: () => ({ key, lock: vi.fn(), keyFor: () => key, vaultKeys, vaults })
}));
vi.mock("@/app/(app)/vault/vault-model", async (original) => ({
    ...(await original<object>()),
    decryptItem: async (raw: VaultItem) => raw,
    decryptFolders: async () => []
}));
vi.mock("@/app/(app)/vault/vault-actions", () => ({
    vaultContentsAction: vi.fn(async () => ({ ciphers: stored, folders: [] })),
    recordItemUseAction: vi.fn(async () => ({})),
    accountIdentityAction: vi.fn(async () => null)
}));
vi.mock("@/app/(app)/vault/share-actions", () => ({ moveItemAction: vi.fn() }));
vi.mock("@/lib/vault/account-identity", () => ({}));
vi.mock("@/app/(app)/vault/vault-polls", () => ({ itemUses: vi.fn(async () => []) }));
vi.mock("@/app/(app)/vault/use-vault-collections", () => ({
    useVaultCollections: () => ({ collections: [] })
}));
vi.mock("@/components/password-state", () => ({ PasswordState: () => null }));

const { VaultApp } = await import("@/app/(app)/vault/vault-app");

beforeEach(() => {
    window.matchMedia = ((query: string) => ({
        matches: query.includes("max-width: 639px"),
        addEventListener: () => {},
        removeEventListener: () => {}
    })) as unknown as typeof window.matchMedia;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
        width: 390,
        height: 800,
        top: 0,
        left: 0,
        right: 390,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({})
    });
    Element.prototype.scrollTo = () => {};
});

afterEach(() => {
    cleanup();
    copyText.mockClear();
    vi.restoreAllMocks();
    window.history.replaceState(null, "");
});

async function open() {
    render(
        <div data-shell-scroll="">
            <VaultApp />
        </div>,
        { wrapper: MessagesWrapper }
    );
    await screen.findByText("Atlas");
}

describe("the phone list", () => {
    it("puts favorites first, then letters", () => {
        const rows = phoneRows([...stored, login("c", "42 club")], "Favorites");
        expect(rows.map((row) => (row.kind === "header" ? row.label : row.item.name))).toEqual([
            "Favorites",
            "Bank",
            "A",
            "Atlas",
            "#",
            "42 club"
        ]);
    });

    it("copies a password from the row's sheet, inside the tap", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Actions for Atlas" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByText("Copy password"));
        // Synchronously: nothing may be awaited between the tap and the write.
        expect(copyText).toHaveBeenCalledWith("secret-a");
    });

    it("offers every kind of item from the floating button", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "New item" }));
        const sheet = screen.getByRole("dialog");
        expect(within(sheet).getAllByRole("button").length).toBeGreaterThanOrEqual(6);
    });
});

describe("the item screen", () => {
    it("opens over the list, copies on a tap, and goes back with history", async () => {
        await open();
        fireEvent.click(screen.getByText("Atlas"));
        expect(document.querySelector("[data-vault-phone=item]")).not.toBeNull();
        expect(screen.queryByText("Bank")).toBeNull();
        expect((window.history.state as { vaultItem?: boolean }).vaultItem).toBe(true);

        fireEvent.click(screen.getByRole("button", { name: "Copy the Password" }));
        expect(copyText).toHaveBeenCalledWith("secret-a");
        expect(screen.queryByText("secret-a")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Back" }));
        await waitFor(() => expect(screen.getByText("Bank")).toBeTruthy());
    });

    it("shows a hidden value in large type from the field's options", async () => {
        await open();
        fireEvent.click(screen.getByText("Atlas"));
        fireEvent.click(screen.getByRole("button", { name: "Options for Password" }));
        fireEvent.click(screen.getByText("Show in large type"));
        expect(within(screen.getByRole("dialog")).getByText("secret-a")).toBeTruthy();
    });
});
