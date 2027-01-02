// @vitest-environment jsdom
/**
 * The password card: it will not save without one, keeps the one there is when none is
 * typed, and takes it off.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let view: Record<string, unknown> = {};
const save = vi.fn(async (_id: string, _input: unknown) => ({}));

const reserve = vi.fn(async (_id: string, _password: unknown) => ({}));

const LINK = { url: "https://shop.example.com/?polaris-access=x", until: 1_900_000_000_000 };
const link = vi.fn(async (_id: string, _input: unknown) => LINK);

vi.mock("../../src/app/(app)/apps/deploy/password-actions", () => ({
    servicePasswordAction: async () => view,
    saveServicePasswordAction: (id: string, input: unknown) => save(id, input),
    saveServiceReserveAction: (id: string, password: unknown) => reserve(id, password),
    servicePasswordLinkAction: (id: string, input: unknown) => link(id, input)
}));
vi.mock("@/components/send-link-button", () => ({
    SendLinkButton: ({ text }: { text: string }) => <span>send {text}</span>
}));

const { PasswordCard } = await import("../../src/app/(app)/apps/deploy/password-card");

Element.prototype.scrollIntoView = () => undefined;

afterEach(() => {
    cleanup();
    save.mockClear();
});

async function card(scope: string | null, more: object = {}): Promise<void> {
    view = { scope, open: [], supported: true, direct: false, addresses: [], ...more };
    render(
        <MessagesWrapper>
            <PasswordCard applicationId="app" canEdit />
        </MessagesWrapper>
    );
    await screen.findByLabelText("Ask for it on");
}
async function choose(name: string): Promise<void> {
    fireEvent.click(screen.getByLabelText("Ask for it on"));
    fireEvent.click(await screen.findByRole("option", { name }));
}
const type = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement;
const closed = () =>
    saveButton().disabled || saveButton().getAttribute("aria-disabled") === "true";

describe("the password card", () => {
    it("asks for a whole one before it saves", async () => {
        await card(null);
        await choose("Previews only");
        expect(closed()).toBe(true);
        type("Password", "short");
        expect(closed()).toBe(true);
        type("Password", "long enough");
        fireEvent.click(saveButton());
        await waitFor(() =>
            expect(save).toHaveBeenCalledWith("app", {
                scope: "previews",
                password: "long enough",
                open: []
            })
        );
        const next = (await screen.findByLabelText("New password")) as HTMLInputElement;
        await waitFor(() => expect(next.value).toBe(""));
    });

    it("keeps the one there is, and takes it off", async () => {
        await card("all", { open: ["/hooks"], direct: true });
        expect(screen.getByText(/no password is asked for/)).toBeTruthy();
        type(/^Paths left open/, "/hooks\n../x");
        expect(closed()).toBe(true);
        type(/^Paths left open/, "/hooks\n/health");
        fireEvent.click(saveButton());
        await waitFor(() =>
            expect(save).toHaveBeenLastCalledWith("app", {
                scope: "all",
                open: ["/hooks", "/health"]
            })
        );
        await choose("Nowhere");
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenLastCalledWith("app", null));
    });

    it("gives out a link for the address and time picked, once there is a password", async () => {
        const addresses = [
            { id: "d1", address: "shop.example.com" },
            { id: "d2", address: "pr-7.example.com" }
        ];
        await card("all", { addresses });
        fireEvent.click(screen.getByLabelText("Address"));
        fireEvent.click(await screen.findByRole("option", { name: "pr-7.example.com" }));
        fireEvent.click(screen.getByLabelText("Works for"));
        fireEvent.click(await screen.findByRole("option", { name: "7 days" }));
        fireEvent.click(screen.getByRole("button", { name: "Create link" }));
        await screen.findByText(LINK.url);
        expect(link).toHaveBeenCalledWith("app", { addressId: "d2", hours: 168 });
        expect(screen.getByText(`send ${LINK.url}`)).toBeTruthy();
        // Not for a password that is about to change.
        type("New password", "another one");
        expect(screen.queryByText(LINK.url)).toBeNull();
    });

    it("offers no link with no password or no address", async () => {
        await card(null);
        expect(screen.queryByRole("button", { name: "Create link" })).toBeNull();
        cleanup();
        await card("previews");
        expect(screen.queryByRole("button", { name: "Create link" })).toBeNull();
    });

    it("sets a backup password, where the service asks for a sign-in", async () => {
        await card(null);
        expect(screen.queryByText("Backup password")).toBeNull();
        cleanup();
        await card(null, { reserve: false });
        fireEvent.click(screen.getByRole("button", { name: "Add password" }));
        const field = await screen.findByLabelText("Backup password", { selector: "input" });
        const button = () => screen.getAllByRole("button", { name: "Save" }).at(-1)!;
        fireEvent.change(field, { target: { value: "short" } });
        expect((button() as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(field, { target: { value: "long enough" } });
        fireEvent.click(button());
        await waitFor(() => expect(reserve).toHaveBeenCalledWith("app", "long enough"));
        cleanup();
        await card(null, { reserve: true });
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));
        await waitFor(() => expect(reserve).toHaveBeenLastCalledWith("app", null));
    });
});
