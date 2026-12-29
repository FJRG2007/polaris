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

vi.mock("../../src/app/(app)/apps/deploy/password-actions", () => ({
    servicePasswordAction: async () => view,
    saveServicePasswordAction: (id: string, input: unknown) => save(id, input)
}));

const { PasswordCard } = await import("../../src/app/(app)/apps/deploy/password-card");

Element.prototype.scrollIntoView = () => undefined;

afterEach(() => {
    cleanup();
    save.mockClear();
});

async function card(scope: string | null, more: object = {}): Promise<void> {
    view = { scope, open: [], supported: true, direct: false, ...more };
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
});
