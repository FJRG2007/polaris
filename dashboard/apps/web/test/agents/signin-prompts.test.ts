/** A sign-in screen is told from a prompt box, and holds the first prompt back. */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";
import { asksToSignIn, awaitingSignIn } from "@/lib/agents/signin-prompts";

const GEMINI = `╭──────────────────────────────────────────╮
│ ? Get started                            │
│                                          │
│   How would you like to authenticate for │
│   this project?                          │
│ ● 1. Sign in with Google                 │
╰──────────────────────────────────────────╯`;

describe("the sign-in screens", () => {
    it.each([
        ["gemini", GEMINI],
        ["gemini", "⠋ Waiting for authentication... (Press Esc or Ctrl+C to cancel)"],
        ["codex", "  Sign in with ChatGPT to use Codex as part of your paid plan\n  or connect an API key"],
        ["claude", " Select login method:\n ❯ 1. Claude account with subscription"]
    ])("%s is recognized", (cli, screen) => {
        expect(asksToSignIn(cli, screen)).toBe(true);
    });

    it("leaves a prompt box, another tool's words and an unknown tool alone", () => {
        expect(asksToSignIn("gemini", "> Type your message or @path/to/file")).toBe(false);
        expect(asksToSignIn("claude", GEMINI)).toBe(false);
        expect(asksToSignIn("opencode", GEMINI)).toBe(false);
    });

    it("waits on the sign-in until a turn runs", () => {
        const seen = (...kinds: string[]) => awaitingSignIn(kinds.map((kind) => ({ kind })));
        expect(seen("signin.needed")).toBe(true);
        expect(seen("signin.needed", "session.start")).toBe(true);
        expect(seen("signin.needed", "prompt")).toBe(false);
        expect(seen("session.start")).toBe(false);
    });

    it("leaves the session needing somebody", () => {
        expect(core.stateAfterEvent("signin.needed")).toBe("waiting");
    });
});
