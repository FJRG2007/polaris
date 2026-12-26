// @vitest-environment jsdom

/**
 * Right-clicking a presentation: a box, several boxes and the empty slide each
 * get a menu that acts on what was clicked, and words being typed stay typed
 * into while the field's own menu has the focus.
 */

import * as Y from "yjs";
import * as deck from "@/lib/office/deck";
import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../setup/i18n";
import { addContextLayer } from "@/lib/context-menu/target";
import * as edits from "@/app/(app)/office/p/[id]/deck-edits";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const held = vi.hoisted(() => ({ doc: null as unknown }));

vi.mock("@/app/(app)/office/use-office-document", () => ({
    useOfficeDocument: () => ({ doc: held.doc, saving: "saved", retry: () => {} })
}));
vi.mock("@/app/(app)/office/saving-note", () => ({ SavingNote: () => null }));
vi.mock("@/components/shortcuts/shortcuts-dialog", () => ({ ShortcutsDialog: () => null }));
vi.mock("@/components/file-picker/use-choose-files", () => ({
    useChooseFiles: () => [async () => [], null]
}));

const { SlidesEditor } = await import("@/app/(app)/office/p/[id]/slides-editor");

let doc: Y.Doc;
let slideId: string;

beforeAll(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        }
    );
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal("matchMedia", () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {}
    }));
});

beforeEach(() => {
    doc = new Y.Doc();
    held.doc = doc;
    slideId = edits.addSlide(doc, 0, "titleBody");
});

afterEach(cleanup);

function boxes(): deck.Box[] {
    return deck.boxesOn(slideId, new Map(edits.boxesOf(doc).entries()));
}

function open() {
    const view = render(
        <ToastProvider>
            <SlidesEditor documentId="d" content={null} editable />
        </ToastProvider>,
        { wrapper: MessagesWrapper }
    );
    const stage = view.container.querySelector<HTMLElement>("[role=group][tabindex='-1']")!;
    const nodes = () => [...stage.querySelectorAll<HTMLElement>("[data-box]")];
    return { view, stage, nodes };
}

const item = (name: RegExp) => screen.getByRole("menuitem", { name });

describe("the slide's right-click menu", () => {
    it("chooses the box it is opened on and acts on it", async () => {
        const { nodes } = open();
        const count = boxes().length;
        fireEvent.contextMenu(nodes()[0]!);
        expect(nodes()[0]!.getAttribute("aria-pressed")).toBe("true");
        for (const name of [/^Cut/, /^Copy/, /^Paste/, /^Duplicate/, /^Arrange/, /^Delete/]) {
            expect(item(name).getAttribute("aria-disabled")).toBeNull();
        }
        fireEvent.click(item(/^Duplicate/));
        await waitFor(() => expect(boxes()).toHaveLength(count + 1));
    });

    it("pastes what its own Copy took", async () => {
        const { nodes } = open();
        const count = boxes().length;
        fireEvent.contextMenu(nodes()[0]!);
        fireEvent.click(item(/^Copy/));
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
        fireEvent.contextMenu(nodes()[0]!);
        await act(async () => {
            fireEvent.click(item(/^Paste/));
        });
        await waitFor(() => expect(boxes()).toHaveLength(count + 1));
    });

    it("keeps several chosen boxes, and offers to group and delete them", async () => {
        const { nodes } = open();
        fireEvent.pointerDown(nodes()[0]!, { button: 0 });
        fireEvent.pointerUp(window);
        fireEvent.pointerDown(nodes()[1]!, { button: 0, shiftKey: true });
        fireEvent.pointerUp(window);
        fireEvent.contextMenu(nodes()[1]!);
        expect(nodes().filter((one) => one.getAttribute("aria-pressed") === "true")).toHaveLength(2);
        expect(item(/^Group/)).toBeTruthy();
        fireEvent.click(item(/^Delete/));
        await waitFor(() => expect(boxes()).toHaveLength(0));
    });

    it("offers the empty slide's options and lets go of the choice", () => {
        const { stage, nodes } = open();
        fireEvent.contextMenu(nodes()[0]!);
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        fireEvent.contextMenu(stage);
        expect(nodes()[0]!.getAttribute("aria-pressed")).toBe("false");
        expect(item(/^Select all/)).toBeTruthy();
        expect(screen.queryByRole("menuitem", { name: /^Delete/ })).toBeNull();
    });

    it("leaves a click on words being typed to the field's own menu", () => {
        const { nodes } = open();
        fireEvent.doubleClick(nodes()[0]!);
        const field = nodes()[0]!.querySelector("textarea")!;
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        act(() => {
            field.dispatchEvent(event);
        });
        expect(event.defaultPrevented).toBe(false);
        expect(screen.queryByRole("menu")).toBeNull();
    });

    it("keeps the words open while the field's menu has the focus", () => {
        const remove = addContextLayer(-1, () => false);
        const menu = document.body.appendChild(document.createElement("div"));
        menu.setAttribute("data-context-menu-fallback", "field");
        menu.tabIndex = -1;
        try {
            const { nodes } = open();
            fireEvent.doubleClick(nodes()[0]!);
            const field = nodes()[0]!.querySelector("textarea")!;
            act(() => field.focus());
            act(() => menu.focus());
            expect(field.isConnected).toBe(true);
            act(() => field.focus());
            act(() => field.blur());
            expect(field.isConnected).toBe(false);
        } finally {
            remove();
            menu.remove();
        }
    });
});
