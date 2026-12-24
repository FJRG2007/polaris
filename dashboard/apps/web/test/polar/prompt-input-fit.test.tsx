// @vitest-environment jsdom
/**
 * The composer's box fits its text, but never to a measurement taken while it
 * is not on screen: that left it zero pixels tall - an input nobody could click
 * - once it was shown again.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PromptInputFooter, PromptInputTextarea, PromptInputTools } from "@/components/polar/elements/prompt-input";

afterEach(cleanup);

describe("the composer's box", () => {
    it("keeps its resting height when it is measured off screen", () => {
        // jsdom lays nothing out, so every box measures as a hidden one does.
        const box = (value: string) => (
            <PromptInputTextarea
                aria-label="Message"
                value={value}
                onChange={() => undefined}
                onSubmitKey={() => undefined}
            />
        );
        const view = render(box(""));
        view.rerender(box("Hello"));
        const field = view.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
        expect(field.style.height).not.toBe("0px");
    });
});

describe("the composer's toolbar", () => {
    it("wraps its controls at any width instead of running past the edge", () => {
        const view = render(
            <div style={{ width: 280 }}>
                <PromptInputFooter data-testid="footer">
                    <PromptInputTools data-testid="tools">
                        <button type="button">+</button>
                        <button type="button">Automatic</button>
                    </PromptInputTools>
                </PromptInputFooter>
            </div>
        );
        const tools = view.getByTestId("tools").className.split(" ");
        expect(tools).toEqual(expect.arrayContaining(["flex-wrap", "min-w-0", "flex-1"]));
        expect(view.getByTestId("footer").className).toContain("min-w-0");
    });

    it("lets the model picker's label shrink and cut instead of pushing its neighbors out", async () => {
        const { MODEL_TRIGGER } = await import("@/components/polar/elements/model-selector");
        expect(MODEL_TRIGGER).toContain("min-w-0");
        expect(MODEL_TRIGGER).toContain("max-w-[60%]");
    });
});
