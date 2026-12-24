// @vitest-environment jsdom

/**
 * Retyping a mailbox already connected, or an address an identity already sends
 * as: the form says so as it is typed and "Show it" lands on that row.
 */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../setup/i18n";
import type { MailAccountView } from "@/lib/mailbox/accounts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined })
}));
vi.mock("@/app/(app)/mail/actions", () => ({
    addAccountAction: async () => ({}),
    discoverAction: async () => ({}),
    saveIdentityAction: async () => ({}),
    deleteIdentityAction: async () => ({})
}));

const { ConnectMailboxDialog } = await import("@/app/(app)/mail/connect-dialog");
const { IdentitiesView } = await import("@/app/(app)/mail/settings/identities/identities-view");

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => cleanup());

describe("connecting a mailbox already here", () => {
    it("says so, and Show it closes the dialog on its row", async () => {
        const onClose = vi.fn();
        render(
            <>
                <ul>
                    <li id="listed-mail-account-fixture-1" tabIndex={-1}>
                        ana@example.test
                    </li>
                </ul>
                <ConnectMailboxDialog
                    title="Add mailbox"
                    links={[]}
                    googleReady={false}
                    microsoftReady={false}
                    publicAddress
                    canSetDomain={false}
                    taken={["ana@example.test"]}
                    takenRowId={(address) =>
                        address.toLowerCase() === "ana@example.test"
                            ? "listed-mail-account-fixture-1"
                            : null
                    }
                    onClose={onClose}
                />
            </>,
            { wrapper: MessagesWrapper }
        );
        fireEvent.change(screen.getByLabelText(/^Email address/), {
            target: { value: "Ana@Example.test" }
        });
        expect(screen.getByText(/That mailbox is already here/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Show it" }));
        expect(onClose).toHaveBeenCalled();
    });
});

describe("adding an identity a mailbox already sends as", () => {
    it("says so, and Show it closes the form on that identity", async () => {
        const account = { id: "fixture-account-1", address: "ana@example.test" } as MailAccountView;
        render(
            <ToastProvider>
                <IdentitiesView
                    accounts={[account]}
                    identities={{
                        [account.id]: [
                            {
                                id: "fixture-identity-1",
                                accountId: account.id,
                                address: "sales@example.test",
                                displayName: "",
                                signature: "",
                                isDefault: false
                            } as never
                        ]
                    }}
                />
            </ToastProvider>,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("button", { name: "Add one" }));
        fireEvent.change(screen.getByLabelText(/^Address/), {
            target: { value: "Sales@example.test" }
        });
        expect(screen.getByText("This mailbox can already send as that address.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Show it" }));
        await waitFor(() =>
            expect(document.activeElement?.id).toBe("listed-mail-identity-fixture-identity-1")
        );
        // The mailbox's own address is not a row: it is named, with nothing to show.
        fireEvent.click(screen.getByRole("button", { name: "Add one" }));
        fireEvent.change(screen.getByLabelText(/^Address/), {
            target: { value: "ana@example.test" }
        });
        expect(screen.getByText("This mailbox can already send as that address.")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
    });
});
