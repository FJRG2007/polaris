// @vitest-environment jsdom

/**
 * Adding a domain the server already receives mail for is refused as it is
 * typed: the dialog names it, Add stays off, and "Show it" closes on its card.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const addDomainAction = vi.fn(async () => ({ id: "fixture-new" }));

vi.mock("@/app/(app)/mail-server/actions", () => ({
    addDomainAction,
    applyDnsAction: vi.fn(),
    listDomainsAction: vi.fn(async () => ({
        domains: [
            {
                id: "fixture-d1",
                name: "example.org",
                enabled: true,
                catchAll: null,
                primary: true,
                zoneFile: ""
            },
            {
                id: "fixture-d2",
                name: "mail.example.net",
                enabled: true,
                catchAll: null,
                primary: false,
                zoneFile: ""
            }
        ]
    })),
    planDnsAction: vi.fn(),
    removeDomainAction: vi.fn(),
    scanDnsAction: vi.fn(),
    setCatchAllAction: vi.fn(),
    storedHealthAction: vi.fn(async () => ({ dns: null }))
}));

const { DnsTab } = await import("@/app/(app)/mail-server/[id]/dns-tab");

afterEach(() => cleanup());

const SERVER = "00000000-0000-4000-8000-000000000001";

async function openAdd() {
    render(<DnsTab serverId={SERVER} />, { wrapper: MessagesWrapper });
    await screen.findByRole("heading", { name: "mail.example.net" });
    fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
    return screen.getByRole("dialog");
}

describe("Add a mail domain", () => {
    it("names a domain already listed as it is typed, however it is spelled, and does not add it", async () => {
        const dialog = await openAdd();
        const field = within(dialog).getByRole("textbox");
        fireEvent.change(field, { target: { value: " Mail.Example.NET " } });
        expect(within(dialog).getByText("Already on your list as mail.example.net.")).toBeTruthy();
        const add = within(dialog).getByRole("button", { name: "Add" }) as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        fireEvent.submit(field.closest("form")!);
        expect(addDomainAction).not.toHaveBeenCalled();

        fireEvent.change(field, { target: { value: "new.example.net" } });
        expect(within(dialog).queryByText(/Already on your list/)).toBeNull();
        expect(
            (within(dialog).getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled
        ).toBe(false);
    });

    it("Show it closes the dialog on the listed domain", async () => {
        const dialog = await openAdd();
        fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "example.org" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Show it" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        const card = screen.getByRole("heading", { name: "example.org" }).closest("section")!;
        await waitFor(() => expect(document.activeElement).toBe(card));
    });
});
