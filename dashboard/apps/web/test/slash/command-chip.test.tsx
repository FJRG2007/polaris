// @vitest-environment jsdom

/**
 * A slash command reads as one wherever it is shown: a chip in the accent
 * color and a monospace face, which offers to run it again only where the
 * conversation answers it and the reader may post, and the words as they were
 * everywhere else.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
    InlineSlashCommand,
    SlashCommandActionsProvider,
    SlashCommandChip,
    SlashCommandText,
    type SlashCommandActionSet
} from "@/components/slash/slash-command-chip";
import { RichText } from "@/components/rich-text/rich-text";

afterEach(cleanup);

const knows =
    (...names: string[]): SlashCommandActionSet["known"] =>
    (name) =>
        names.includes(name);

describe("the command chip", () => {
    it("draws the command in the accent color and a monospace face", () => {
        render(<SlashCommandChip name="online" />, { wrapper: MessagesWrapper });
        const chip = document.querySelector("[data-slash-command]") as HTMLElement;
        expect(chip.textContent).toContain("/online");
        expect(chip.className).toContain("text-primary");
        expect(chip.className).toContain("font-mono");
        expect(chip.tagName).toBe("SPAN");
    });

    it("keeps a long name whole in its title while the face truncates", () => {
        const name = `deploy-${"x".repeat(60)}`;
        render(<SlashCommandChip name={name} />, { wrapper: MessagesWrapper });
        const chip = document.querySelector("[data-slash-command]") as HTMLElement;
        expect(chip.getAttribute("title")).toBe(`/${name}`);
        expect(chip.querySelector(".truncate")?.textContent).toBe(`/${name}`);
        expect(chip.className).toContain("max-w-full");
    });

    it("offers to run and to edit a command the conversation answers", async () => {
        const run = vi.fn();
        const edit = vi.fn();
        const user = userEvent.setup();
        render(
            <SlashCommandActionsProvider value={{ known: knows("online"), run, edit }}>
                <SlashCommandChip name="online" />
            </SlashCommandActionsProvider>,
            { wrapper: MessagesWrapper }
        );
        await user.click(screen.getByRole("button", { name: "Command /online" }));
        await user.click(await screen.findByRole("menuitem", { name: "Run /online" }));
        expect(run).toHaveBeenCalledWith("/online");
        await user.click(screen.getByRole("button", { name: "Command /online" }));
        await user.click(await screen.findByRole("menuitem", { name: "Edit before sending" }));
        expect(edit).toHaveBeenCalledWith("/online ");
    });

    it("only draws a command the conversation does not answer", () => {
        render(
            <SlashCommandActionsProvider value={{ known: knows("online"), run: vi.fn() }}>
                <SlashCommandChip name="weather" />
            </SlashCommandActionsProvider>,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByRole("button")).toBeNull();
        expect(document.querySelector("[data-slash-command]")?.textContent).toContain("/weather");
    });
});

describe("a sent message that is a command", () => {
    it("shows the command as a chip and its words after it", () => {
        render(<SlashCommandText text="/rename Quarterly plan" />, { wrapper: MessagesWrapper });
        const chip = document.querySelector("[data-slash-command]") as HTMLElement;
        expect(chip.textContent).toContain("/rename");
        expect(chip.textContent).not.toContain("Quarterly");
        expect(document.body.textContent).toContain("Quarterly plan");
    });

    it("leaves a path or a command mid-sentence as it was", () => {
        render(
            <>
                <SlashCommandText text="/usr/bin is on the path" />
                <SlashCommandText text="hello /online" />
            </>,
            { wrapper: MessagesWrapper }
        );
        expect(document.querySelector("[data-slash-command]")).toBeNull();
    });
});

describe("a command named inside a message", () => {
    const actions: SlashCommandActionSet = { known: knows("online", "compact"), run: vi.fn() };

    it("is tappable where the conversation answers it", () => {
        render(
            <SlashCommandActionsProvider value={actions}>
                <RichText value="Type /online to see who is on, or `/compact` to make room." />
            </SlashCommandActionsProvider>,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("button", { name: "Command /online" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Command /compact" })).toBeTruthy();
        expect(document.body.textContent).toContain("to see who is on");
    });

    it("stays words where nobody answers it, and outside a conversation", () => {
        render(
            <>
                <SlashCommandActionsProvider value={actions}>
                    <RichText value="See /weather and https://example.test/online" />
                </SlashCommandActionsProvider>
                <RichText value="Type /online to see who is on." />
                <InlineSlashCommand name="online">plain</InlineSlashCommand>
            </>,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByRole("button")).toBeNull();
        expect(document.querySelector("[data-slash-command]")).toBeNull();
    });
});
