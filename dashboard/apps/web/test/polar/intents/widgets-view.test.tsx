// @vitest-environment jsdom

/**
 * The widgets as drawn: a card answered in a live chat offers "Ask Polar about
 * this" and, for a translation, edits that translate again; a `render_ui`
 * layout draws its known nodes, drops the rest, and sends its actions back
 * into the chat; a structured tool result is drawn as a list.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { withMessages } = await import("../../setup/i18n");
const { PolarVisualView } = await import("@/components/polar/visuals/visual-view");
const { UiTreeView } = await import("@/components/polar/visuals/ui-tree-view");
const { listTreeOf } = await import("@/lib/polar/tool-results");
const visuals = await import("@/lib/polar/visuals");

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const translation = visuals.visualOf({
    view: { kind: "translation", from: "en", to: "es", source: "Good morning", translation: "Buenos días" }
})!;

describe("a widget in a live chat", () => {
    it("asks Polar about itself", () => {
        const onAsk = vi.fn();
        render(withMessages(<PolarVisualView visual={translation} onAsk={onAsk} />));
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar about this" }));
        expect(onAsk).toHaveBeenCalledWith("Tell me more about this: Translation");
    });

    it("offers no ask and no editing where nothing can be sent", () => {
        render(withMessages(<PolarVisualView visual={translation} />));
        expect(screen.queryByRole("button", { name: "Ask Polar about this" })).toBeNull();
        expect(screen.queryByRole("textbox", { name: "Text to translate" })).toBeNull();
    });

    it("translates an edit again once the typing stops", async () => {
        vi.useFakeTimers();
        const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ translation: "Buenas noches", from: "en", to: "es" }))
        );
        render(withMessages(<PolarVisualView visual={translation} onAsk={() => undefined} />));
        fireEvent.change(screen.getByRole("textbox", { name: "Text to translate" }), {
            target: { value: "Good night" }
        });
        expect(fetched).not.toHaveBeenCalled();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(700);
        });
        expect(fetched).toHaveBeenCalledOnce();
        const [url, init] = fetched.mock.calls[0]!;
        expect(url).toBe("/api/polar/widgets/translate");
        expect(JSON.parse(String(init?.body))).toEqual({ text: "Good night", from: "en", to: "es" });
        expect(screen.getByText("Buenas noches")).toBeTruthy();
    });
});

describe("a render_ui layout", () => {
    it("draws known nodes, drops unknown ones and escapes text", () => {
        render(
            withMessages(
                <UiTreeView
                    input={{
                        v: 1,
                        n: [
                            {
                                t: "card",
                                title: "Laptops",
                                c: [
                                    { t: "table", cols: ["Model", "Price"], rows: [["A", 999], ["B", 1299]] },
                                    { t: "script", v: "alert(1)" },
                                    { t: "text", v: "<b>not bold</b>" },
                                    { t: "badge", v: "Best value", tone: "ok" }
                                ]
                            }
                        ]
                    }}
                />
            )
        );
        expect(screen.getByRole("heading", { name: "Laptops" })).toBeTruthy();
        expect(screen.getByText("1,299")).toBeTruthy();
        expect(screen.getByText("<b>not bold</b>")).toBeTruthy();
        expect(screen.getByText("Best value")).toBeTruthy();
        expect(document.querySelector("b")).toBeNull();
    });

    it("sends a button's message and a form's values back into the chat", () => {
        const onAction = vi.fn();
        render(
            withMessages(
                <UiTreeView
                    onAction={onAction}
                    input={{
                        n: [
                            { t: "button", l: "Cheaper ones", a: { send: "Show cheaper laptops" } },
                            {
                                t: "form",
                                submit: "Filter",
                                a: { send: "Filter the laptops" },
                                c: [{ t: "input", id: "budget", l: "Budget", v: "1000" }]
                            }
                        ]
                    }}
                />
            )
        );
        fireEvent.click(screen.getByRole("button", { name: "Cheaper ones" }));
        expect(onAction).toHaveBeenLastCalledWith("Show cheaper laptops");
        fireEvent.click(screen.getByRole("button", { name: "Filter" }));
        expect(onAction).toHaveBeenLastCalledWith("Filter the laptops\n\nBudget: 1000");
    });

    it("draws its buttons disabled where nothing can be sent", () => {
        render(withMessages(<UiTreeView input={{ n: [{ t: "button", l: "Go", a: { send: "go" } }] }} />));
        expect((screen.getByRole("button", { name: "Go" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("links an image the model named instead of loading it", () => {
        const src = "https://images.example.test/a.png?d=secret";
        const { container } = render(withMessages(<UiTreeView input={{ n: [{ t: "image", src, alt: "Chart" }] }} />));
        expect(container.querySelector("img")).toBeNull();
        expect(screen.getByRole("link", { name: "Chart" }).getAttribute("href")).toBe(src);
    });
});

describe("a structured tool result", () => {
    it("is drawn as a list without the model writing it out", () => {
        const tree = listTreeOf({
            ok: true,
            text: "TSK-1 ...",
            data: {
                tasks: [
                    { reference: "TSK-1", name: "Write the report", status: "In progress" },
                    { reference: "TSK-2", name: "Review the budget", status: "Done" }
                ]
            }
        });
        render(withMessages(<UiTreeView input={tree} />));
        expect(screen.getByText("Write the report")).toBeTruthy();
        expect(screen.getByText("TSK-2")).toBeTruthy();
        expect(screen.getByText("In progress")).toBeTruthy();
    });
});
