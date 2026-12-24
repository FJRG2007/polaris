// @vitest-environment jsdom
/**
 * A connected source that listed nothing says so in the picker, with the reason
 * in the reader's words and a way to sign in again where that is the fix.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MessagesWrapper } from "../setup/i18n";
import { SourceProblemNotes } from "@/components/polar/elements/source-problem-notes";
import { needsReconnect, readProblems } from "@/lib/polar/source-problems";

afterEach(cleanup);

describe("SourceProblemNotes", () => {
    it("says which source and why, with a way to reconnect for an expired sign-in", () => {
        render(<SourceProblemNotes problems={[{ source: "chatgpt-plan", reason: "expired" }]} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("ChatGPT plan: sign-in expired")).toBeTruthy();
        expect(screen.getByRole("link", { name: "Reconnect" }).getAttribute("href")).toBe(
            "/polar/settings/providers?reconnect=CODEX_CHATGPT_AUTH"
        );
    });

    it("Reconnect opens the sign-in of the very account the note names", () => {
        render(
            <SourceProblemNotes
                problems={[{ source: "claude-subscription", reason: "expired", account: "Claude - Home", accountId: "home-row" }]}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByText("Claude - Home: sign-in expired")).toBeTruthy();
        expect(screen.getByRole("link", { name: "Reconnect" }).getAttribute("href")).toBe(
            "/polar/settings/providers?reconnect=CLAUDE_CODE_OAUTH_TOKEN&account=home-row"
        );
    });

    it("offers no reconnect for a source that could not be reached", () => {
        render(<SourceProblemNotes problems={[{ source: "chatgpt-plan", reason: "unreachable" }]} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("ChatGPT plan: could not be reached")).toBeTruthy();
        expect(screen.queryByRole("link")).toBeNull();
    });

    it("draws nothing without problems", () => {
        const { container } = render(<SourceProblemNotes problems={[]} />, { wrapper: MessagesWrapper });
        expect(container.textContent).toBe("");
    });
});

describe("source problems", () => {
    it("reconnects only where signing in again is the fix", () => {
        expect(needsReconnect({ reason: "expired" })).toBe(true);
        expect(needsReconnect({ reason: "signed-out" })).toBe(true);
        expect(needsReconnect({ reason: "failed" })).toBe(false);
    });

    it("reads an answer from before problems existed as none", () => {
        expect(readProblems(undefined)).toEqual([]);
        expect(readProblems([{ source: "nope", reason: "x" }])).toEqual([]);
        expect(readProblems([{ source: "chatgpt-plan", reason: "failed" }])).toHaveLength(1);
    });
});
