import { describe, expect, it } from "vitest";
import { readSigninScreen, signinRefusalIn } from "@/lib/agents/signin-screen";

const CLI_TEXT =
    'Enable device code sign-in for Codex, Excel, PowerPoint, and Word in ChatGPT Security Settings, then run "codex login --device-auth" again.';

describe("signinRefusalIn", () => {
    it("recognizes the Codex device-code refusal", () => {
        expect(signinRefusalIn(CLI_TEXT)).toBe("device-code-disabled");
    });

    it("recognizes it wrapped across terminal lines", () => {
        const wrapped = CLI_TEXT.replace(/(.{40}) /g, "$1\n");
        expect(signinRefusalIn(wrapped)).toBe("device-code-disabled");
    });

    it("ignores an ordinary device sign-in screen", () => {
        const screen = "Open https://auth.openai.com/codex/device and enter the code ABCD-12345";
        expect(signinRefusalIn(screen)).toBeNull();
    });

    it("is carried by the parsed screen", () => {
        expect(readSigninScreen(`${CLI_TEXT}\n`).refusal).toBe("device-code-disabled");
        expect(readSigninScreen("Starting sign-in\n").refusal).toBeNull();
    });
});
