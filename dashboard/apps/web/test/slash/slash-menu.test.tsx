// @vitest-environment jsdom

/**
 * The "/" list names each command the way Claude Code's and Discord's do: the
 * name in the command face, what it takes beside it, and what it does after.
 */

import { Terminal } from "lucide-react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuItems } from "@/components/rich-text/block-menu";
import { cleanup, render, screen } from "@testing-library/react";
import { SuggestionList } from "@/components/rich-text/suggestion-list";

afterEach(cleanup);

describe("the slash menu", () => {
    it("shows a command's name, what it takes and what it does", () => {
        render(
            <SuggestionList
                id="slash"
                items={[
                    {
                        key: "rename",
                        label: "/rename",
                        command: true,
                        hint: "[new name]",
                        detail: "Rename this conversation",
                        icon: Terminal
                    }
                ]}
                active={0}
                onPick={vi.fn()}
                onHover={vi.fn()}
            />,
            { wrapper: MessagesWrapper }
        );
        const row = screen.getByRole("option");
        const name = row.querySelector("[data-slash-command]") as HTMLElement;
        expect(name.className).toContain("font-mono");
        expect(name.textContent).toContain("/rename");
        expect(row.querySelector("[data-slash-hint]")?.textContent).toBe("[new name]");
        expect(row.textContent).toContain("Rename this conversation");
        expect(row.getAttribute("title")).toBe("/rename [new name]: Rename this conversation");
    });

    it("draws a row that is not a command as before", () => {
        render(
            <SuggestionList
                id="blocks"
                items={[{ key: "text", label: "Text", icon: Terminal }]}
                active={0}
                onPick={vi.fn()}
                onHover={vi.fn()}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("option").querySelector("[data-slash-command]")).toBeNull();
    });

    it("gives a conversation's command its hint apart from its name", () => {
        const [first] = menuItems([{ name: "ask", description: "Ask Polar", hint: "question" }], "");
        expect(first).toMatchObject({ label: "/ask", command: true, hint: "[question]" });
    });
});
