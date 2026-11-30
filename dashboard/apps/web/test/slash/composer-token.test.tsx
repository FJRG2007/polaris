// @vitest-environment jsdom

/**
 * The composer marks the command a message starts with as it is typed, shows
 * what it takes until something is typed there, and treats it as one piece:
 * Backspace right after it removes it whole. Words that are not a command
 * stay plain.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PromptInputTextarea } from "@/components/polar/elements/prompt-input";
import { leadingCommand, splitInlineCommands, tokenKeyEdit } from "@/lib/slash/command-token";

afterEach(cleanup);

const known = (name: string) => name === "rename";

function Box({ value, onValueEdit = vi.fn() }: { value: string; onValueEdit?: (value: string) => void }) {
    const token = leadingCommand(value, known);
    return (
        <PromptInputTextarea
            aria-label="Message"
            value={value}
            onChange={() => undefined}
            onSubmitKey={vi.fn()}
            command={token ? { token, hint: "[new name]" } : null}
            onValueEdit={onValueEdit}
        />
    );
}

describe("the command in the composer", () => {
    it("marks a recognized command and shows what it takes", () => {
        render(<Box value="/rename" />, { wrapper: MessagesWrapper });
        const mark = document.querySelector("mark[data-slash-command]") as HTMLElement;
        expect(mark.textContent).toBe("/rename");
        expect(mark.className).toContain("text-transparent");
        expect(mark.className).toContain("bg-primary/10");
        expect(document.querySelector("[data-slash-hint]")?.textContent).toContain("[new name]");
        expect(screen.getByRole("textbox").getAttribute("aria-describedby")).toBeTruthy();
    });

    it("hides the hint once something is typed after the command", () => {
        render(<Box value="/rename Plan" />, { wrapper: MessagesWrapper });
        expect(document.querySelector("mark[data-slash-command]")?.textContent).toBe("/rename");
        expect(document.querySelector("[data-slash-hint]")).toBeNull();
    });

    it("leaves unknown text plain", () => {
        render(<Box value="/weather today" />, { wrapper: MessagesWrapper });
        expect(document.querySelector("[data-slash-command]")).toBeNull();
    });

    it("removes the whole command with one Backspace right after it", () => {
        const onValueEdit = vi.fn();
        render(<Box value="/rename Plan" onValueEdit={onValueEdit} />, { wrapper: MessagesWrapper });
        const box = screen.getByRole("textbox") as HTMLTextAreaElement;
        box.setSelectionRange(7, 7);
        fireEvent.keyDown(box, { key: "Backspace" });
        expect(onValueEdit).toHaveBeenCalledWith("Plan");
    });
});

describe("reading a command out of text", () => {
    it("finds the leading command and what follows it", () => {
        expect(leadingCommand("/rename  Plan")).toMatchObject({ name: "rename", end: 7, rest: " Plan" });
        expect(leadingCommand("/usr/bin")).toBeNull();
        expect(leadingCommand("/weather", known)).toBeNull();
    });

    it("steps over the command with the arrows", () => {
        const token = leadingCommand("/rename x")!;
        expect(tokenKeyEdit("/rename x", token, "ArrowRight", 2, 2)).toEqual({ value: "/rename x", caret: 7 });
        expect(tokenKeyEdit("/rename x", token, "ArrowLeft", 7, 7)).toEqual({ value: "/rename x", caret: 0 });
        expect(tokenKeyEdit("/rename x", token, "ArrowLeft", 9, 9)).toBeNull();
    });

    it("cuts the commands a sentence names, never a path or a link", () => {
        expect(splitInlineCommands("Type /online, or (/status).")).toEqual([
            { text: "Type " },
            { text: "/online", command: "online" },
            { text: ", or (" },
            { text: "/status", command: "status" },
            { text: ")." }
        ]);
        expect(splitInlineCommands("see /usr/bin and https://x.test/a")).toEqual([
            { text: "see /usr/bin and https://x.test/a" }
        ]);
    });
});
