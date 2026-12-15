// @vitest-environment jsdom

/**
 * A recipient in the composer shows where the mail actually goes.
 *
 * The chip used to draw only the contact's name; the address was in a hover
 * title alone and a click on the chip did nothing, so nobody could see which
 * address To, Cc or Bcc held. What is pinned: the address is drawn beside the
 * name, a chip with no name is its address, the chip opens a menu with the
 * address and Copy, Edit and Remove, Backspace on a focused chip removes it, and
 * an address the field would never accept is flagged.
 */

import * as core from "@polaris/core";
import { useState } from "react";
import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecipientField } from "@/app/(app)/mail/recipient-field";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const copyText = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/app/(app)/mail/contact-suggestions", () => ({
    useContactSuggestions: () => ({
        suggestions: [],
        highlight: 0,
        clear: () => undefined,
        move: () => undefined,
        setHighlight: () => undefined
    }),
    ContactSuggestionList: () => null
}));

vi.mock("@polaris/ui/clipboard", async (original) => ({
    ...(await original<object>()),
    copyText,
    writeClipboardText: copyText
}));

afterEach(cleanup);

const NAMED = { name: "Ana Sample", address: "ana@example.com" };
const BARE = { name: "", address: "team@example.com" };

function draw(value: core.MailAddress[], onChange = vi.fn()) {
    render(
        <ToastProvider>
            <RecipientField label="To" value={value} onChange={onChange} />
        </ToastProvider>,
        { wrapper: MessagesWrapper }
    );
    return onChange;
}

/** Radix opens its menu on a pointer press, not on a click. */
function open(chip: HTMLElement): void {
    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false, pointerType: "mouse" });
}

describe("a recipient chip in the composer", () => {
    it("shows the address next to the name", () => {
        draw([NAMED]);
        const chip = screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ });
        expect(chip.textContent).toContain("Ana Sample");
        expect(chip.textContent).toContain("ana@example.com");
        expect(chip.getAttribute("title")).toBe("Ana Sample <ana@example.com>");
        expect(chip.querySelectorAll("[title]")).toHaveLength(0);
    });

    it("shows the address alone when there is no name", () => {
        draw([BARE]);
        const chip = screen.getByRole("button", { name: /^team@example.com, open options/ });
        expect(chip.textContent).toBe("team@example.com");
    });

    it("opens a menu with the address, Copy, Edit and Remove", async () => {
        draw([NAMED]);
        open(screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ }));
        const menu = await screen.findByRole("menu");
        expect(menu.textContent).toContain("ana@example.com");
        expect(screen.getByRole("menuitem", { name: "Copy address" })).toBeDefined();
        expect(screen.getByRole("menuitem", { name: "Edit" })).toBeDefined();
        expect(screen.getByRole("menuitem", { name: "Remove" })).toBeDefined();

        await act(async () => {
            fireEvent.click(screen.getByRole("menuitem", { name: "Copy address" }));
        });
        expect(copyText).toHaveBeenCalledWith("ana@example.com");
    });

    it("turns back into editable text on Edit", async () => {
        const onChange = draw([NAMED]);
        open(screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
        expect(onChange).toHaveBeenCalledWith([]);
        expect((screen.getByRole("textbox", { name: "To" }) as HTMLInputElement).value).toBe(
            "ana@example.com"
        );
    });

    it("keeps half-typed text through an Edit and gives it back once finished", async () => {
        function Held() {
            const [value, setValue] = useState<core.MailAddress[]>([NAMED]);
            return <RecipientField label="To" value={value} onChange={setValue} />;
        }
        render(
            <ToastProvider>
                <Held />
            </ToastProvider>,
            { wrapper: MessagesWrapper }
        );
        const box = screen.getByRole("textbox", { name: "To" }) as HTMLInputElement;
        fireEvent.change(box, { target: { value: "bo" } });
        open(screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
        expect(box.value).toBe("ana@example.com");
        fireEvent.keyDown(box, { key: "Enter" });
        expect(screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ })).toBeDefined();
        expect(box.value).toBe("bo");
    });

    it("hands the focus back to the field when removed from its menu", async () => {
        function Held() {
            const [value, setValue] = useState<core.MailAddress[]>([NAMED, BARE]);
            return <RecipientField label="To" value={value} onChange={setValue} />;
        }
        render(
            <ToastProvider>
                <Held />
            </ToastProvider>,
            { wrapper: MessagesWrapper }
        );
        open(screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
        expect(screen.queryByRole("button", { name: /Ana Sample <ana@example.com>/ })).toBeNull();
        await waitFor(() =>
            expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "To" }))
        );
    });

    it("is removed by Backspace while focused", () => {
        const onChange = draw([NAMED, BARE]);
        const chip = screen.getByRole("button", { name: /Ana Sample <ana@example.com>/ });
        chip.focus();
        fireEvent.keyDown(chip, { key: "Backspace" });
        expect(onChange).toHaveBeenCalledWith([BARE]);
    });

    it("flags an address that is not one", () => {
        draw([{ name: "", address: "not-an-address" }]);
        const chip = screen.getByRole("button", { name: /not a valid address/ });
        expect(chip.getAttribute("aria-invalid")).toBe("true");
    });
});
