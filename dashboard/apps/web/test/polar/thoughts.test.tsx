// @vitest-environment jsdom
/** A model's thinking in one line, its runs joined, and how it is drawn. */

import { MessagesWrapper } from "../setup/i18n";
import { effortCallOptions } from "@/lib/polar/effort";
import { afterEach, describe, expect, it } from "vitest";
import { joinThoughts, thoughtLine } from "@/lib/polar/thoughts";
import { Reasoning } from "@/components/polar/elements/reasoning";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

describe("the line thinking is told by", () => {
    it("is its last heading, else the first whole sentence of its latest paragraph", () => {
        expect(
            thoughtLine("**Reading the file**\n\nI open it.\n\n**Checking `total`**\n\nNow I")
        ).toBe("Checking total");
        expect(thoughtLine("**Reading the file**\nI open it. It is")).toBe("Reading the file");
        expect(thoughtLine("## Plan the move ##\nFirst")).toBe("Plan the move");
        expect(
            thoughtLine("The user wants a plan. It has five steps.\n\nVersion 2.5 of a.ts is")
        ).toBe("The user wants a plan");
        expect(thoughtLine("- The table is 2.5 TB big. So")).toBe("The table is 2.5 TB big");
    });
    it("waits for something whole, and never runs long", () => {
        expect(thoughtLine("")).toBeNull();
        expect(thoughtLine("The user wan")).toBeNull();
        expect(thoughtLine("** **")).toBeNull();
        expect(thoughtLine(`${"word ".repeat(60)}end. `)!.length).toBeLessThanOrEqual(90);
    });
});

it("joins a run of thinking and drops what came without words", () => {
    const parts = ["tool a", "~", "tool b", "~one", "~", "~two", "tool c"];
    expect(joinThoughts(parts, (part) => (part.startsWith("~") ? part.slice(1) : null))).toEqual([
        { part: "tool a", text: null, parts: ["tool a"] },
        { part: "tool b", text: null, parts: ["tool b"] },
        { part: "~one", text: "one\n\ntwo", parts: ["~one", "~two"] },
        { part: "tool c", text: null, parts: ["tool c"] }
    ]);
});

it("passes by while it streams, folds to its line, and opens whole", () => {
    const draw = (isStreaming: boolean, alone = false) => (
        <MessagesWrapper>
            <Reasoning
                isStreaming={isStreaming}
                alone={alone}
                text={"**Checking the total**\n\nVAT is missing."}
            />
        </MessagesWrapper>
    );
    const view = render(draw(true));
    expect(view.container.querySelector("[data-passing]")!.textContent).toContain(
        "VAT is missing."
    );
    view.rerender(draw(false));
    expect(screen.queryByText("VAT is missing.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Checking the total" }));
    expect(screen.getByText("VAT is missing.")).toBeTruthy();
    view.rerender(draw(false, true));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("VAT is missing.")).toBeTruthy();
});

it("asks for the words of thinking a model does anyway, and turns none on", () => {
    const words = (provider: string, model: string, reasoning = true) =>
        effortCallOptions({ provider, model, reasoning }, undefined).providerOptions;
    const shown = { anthropic: { thinking: { type: "adaptive", display: "summarized" } } };
    expect(words("anthropic", "claude-opus-5-6")).toEqual(shown);
    expect(words("anthropic", "claude-haiku-5-5")).toEqual(shown);
    for (const older of [
        "claude-opus-4-8",
        "claude-haiku-4-5-20251001",
        "claude-3-5-sonnet-20241022"
    ])
        expect(words("anthropic", older)).toBeUndefined();
    expect(words("anthropic", "claude-opus-5-6", false)).toBeUndefined();
    expect(words("google-ai", "gemini-3.8-pro")).toEqual({
        google: { thinkingConfig: { includeThoughts: true } }
    });
});
