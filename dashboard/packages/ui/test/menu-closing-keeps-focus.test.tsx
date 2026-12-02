// @vitest-environment jsdom

/**
 * A menu fading out must not take the focus back from the field its option
 * opened (BUG-0223).
 *
 * Edit in a message's menu puts the words in the composer and the caret in it.
 * The menu then stays on the screen for its exit animation, with the pointer
 * still resting on Edit, and the option shrinking out from under it is a
 * pointer leaving it - which made the menu focus itself. Typing straight away
 * sent all but the first letter or two to the menu.
 *
 * jsdom runs no animations, so the exit animation is the computed style a
 * browser reports: a different animation once the menu says it is closed,
 * which is what keeps Radix's menu on screen until the animation ends.
 */

import { useEffect, useRef, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../src/components/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../src/components/dropdown-menu";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
        const style = real(element, pseudo);
        if (!element.hasAttribute("data-radix-menu-content")) return style;
        return new Proxy(style, {
            get(target, key) {
                if (key === "animationName") return element.getAttribute("data-state") === "closed" ? "menu-out" : "menu-in";
                const value = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            }
        });
    });
});

afterEach(cleanup);

/** The box Edit opens: it takes the caret a tick after it appears, as the composer does. */
function EditBox() {
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => {
        const timer = window.setTimeout(() => ref.current?.focus(), 0);
        return () => window.clearTimeout(timer);
    }, []);
    return <input ref={ref} aria-label="edit box" />;
}

function WithDropdown() {
    const [editing, setEditing] = useState(false);
    return (
        <>
            <DropdownMenu defaultOpen>
                <DropdownMenuTrigger>More for this message</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem onSelect={() => setEditing(true)}>Edit</DropdownMenuItem>
                    <DropdownMenuItem>Delete</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {editing && <EditBox />}
        </>
    );
}

function WithContextMenu() {
    const [editing, setEditing] = useState(false);
    return (
        <>
            <ContextMenu>
                <ContextMenuTrigger>a message</ContextMenuTrigger>
                <ContextMenuContent>
                    <ContextMenuItem onSelect={() => setEditing(true)}>Edit</ContextMenuItem>
                    <ContextMenuItem>Delete</ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
            {editing && <EditBox />}
        </>
    );
}

const mouse = { pointerType: "mouse" };

/** Choose Edit, then wait for the box to have the caret while the menu is still fading out. */
async function chooseEdit(): Promise<{ edit: HTMLElement; box: HTMLElement }> {
    const edit = screen.getByRole("menuitem", { name: "Edit" });
    fireEvent.pointerMove(edit, mouse);
    expect(document.activeElement).toBe(edit);
    fireEvent.click(edit);
    const box = await screen.findByLabelText("edit box");
    await waitFor(() => expect(document.activeElement).toBe(box));
    // Still on screen, closed: the window the bug lived in.
    expect(edit.closest("[data-radix-menu-content]")?.getAttribute("data-state")).toBe("closed");
    return { edit, box };
}

describe.each([
    ["a dropdown menu", () => render(<WithDropdown />)],
    [
        "a right-click menu",
        () => {
            render(<WithContextMenu />);
            fireEvent.contextMenu(screen.getByText("a message"), { clientX: 10, clientY: 10 });
        }
    ]
])("%s fading out after Edit", (_, open) => {
    it("leaves the caret in the box when the option slides out from under the pointer", async () => {
        open();
        const { edit, box } = await chooseEdit();
        fireEvent.pointerLeave(edit, mouse);
        expect(document.activeElement).toBe(box);
    });

    it("leaves the caret in the box when the pointer moves over the fading options", async () => {
        open();
        const { box } = await chooseEdit();
        fireEvent.pointerMove(screen.getByRole("menuitem", { name: "Delete", hidden: true }), mouse);
        expect(document.activeElement).toBe(box);
        await act(async () => {});
        expect(document.activeElement).toBe(box);
    });
});
