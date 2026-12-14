// @vitest-environment jsdom

/**
 * The passkeys table on screen: the search and the cuts sit above it, a typed
 * search and a changed cut each ask the server for the top of the list again
 * with exactly what was chosen, a search nothing matches says so, and both
 * buttons stay on every row.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { PasskeyView } from "@/lib/passkey-directory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const list = vi.hoisted(() => ({ listPasskeysPageAction: vi.fn() }));
vi.mock("@/app/(app)/account/list-actions", () => list);
// Radix's select cannot be driven in jsdom; a native one takes the same props.
vi.mock("@polaris/ui", async (original) => ({
    ...(await original<typeof import("@polaris/ui")>()),
    Select: ({
        value,
        onValueChange,
        options,
        "aria-label": label
    }: {
        value: string;
        onValueChange: (value: string) => void;
        options: { value: string; label: string }[];
        "aria-label"?: string;
    }) => (
        <select
            aria-label={label}
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
        >
            {options.map((option) => (
                <option key={option.value} value={option.value}>
                    {option.label}
                </option>
            ))}
        </select>
    )
}));
vi.mock("@/components/relative-time", () => ({ RelativeTime: ({ iso }: { iso: string }) => iso }));

const { PasskeysTable } = await import("@/app/(app)/account/security/passkeys-table");
const { PASSKEY_FILTER_ALL } = await import("@/lib/account-lists/filters");

function passkey(id: string, name: string, overrides: Partial<PasskeyView> = {}): PasskeyView {
    return {
        id,
        name,
        host: "polaris.example.test",
        hosts: ["polaris.example.test"],
        relatedHosts: [],
        browser: "Chrome",
        os: "Windows",
        ip: null,
        originSeenAt: null,
        addedAt: "2026-10-01T00:00:00.000Z",
        lastUsedAt: null,
        disabledAt: null,
        kind: "passkey",
        ...overrides
    };
}

const LAPTOP = passkey("0190a000-0000-7000-8000-000000000001", "Laptop");
const KEY = passkey("0190a000-0000-7000-8000-000000000002", "YubiKey", { kind: "securityKey" });

function draw() {
    return render(
        <PasskeysTable
            first={{ items: [LAPTOP, KEY], next: null }}
            keepReason={null}
            relating={false}
            removing={false}
            onToggle={() => undefined}
            onRemove={() => undefined}
        />,
        { wrapper: MessagesWrapper }
    );
}

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
});

describe("the passkeys table", () => {
    it("paints the first page with both actions on every row and marks a security key", () => {
        draw();
        expect(list.listPasskeysPageAction).not.toHaveBeenCalled();
        const key = screen.getByText("YubiKey", { selector: "p" }).closest("tr")!;
        expect(within(key).getAllByText("Security key").length).toBeGreaterThan(0);
        for (const name of ["Laptop", "YubiKey"]) {
            const row = screen.getByText(name, { selector: "p" }).closest("tr")!;
            expect(within(row).getByRole("switch", { name: `Disable ${name}` })).toBeTruthy();
            expect(within(row).getByRole("button", { name: `Remove ${name}` })).toBeTruthy();
        }
    });

    it("asks the server again for a cut, and for a settled search", async () => {
        list.listPasskeysPageAction.mockResolvedValue({ items: [KEY], next: null });
        draw();
        fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), {
            target: { value: "securityKey" }
        });
        await waitFor(() =>
            expect(list.listPasskeysPageAction).toHaveBeenLastCalledWith(
                null,
                { query: "", filter: { ...PASSKEY_FILTER_ALL, kind: "securityKey" } },
                undefined
            )
        );
        await waitFor(() => expect(screen.queryByText("Laptop", { selector: "p" })).toBeNull());

        vi.useFakeTimers();
        list.listPasskeysPageAction.mockResolvedValue({ items: [], next: null });
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  nothing " } });
        await act(async () => {
            vi.advanceTimersByTime(400);
        });
        vi.useRealTimers();
        await waitFor(() =>
            expect(list.listPasskeysPageAction).toHaveBeenLastCalledWith(
                null,
                { query: "nothing", filter: { ...PASSKEY_FILTER_ALL, kind: "securityKey" } },
                undefined
            )
        );
        expect(await screen.findByText("Nothing matches this search or filter.")).toBeTruthy();
    });

    it("offers a retry when a page cannot be read", async () => {
        list.listPasskeysPageAction.mockResolvedValue({ error: "failed" });
        draw();
        fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
            target: { value: "off" }
        });
        expect(await screen.findByText("This list couldn't be loaded.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });
});
