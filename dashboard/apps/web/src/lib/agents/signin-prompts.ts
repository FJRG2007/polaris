/**
 * Telling an agent's sign-in screen from its prompt box.
 *
 * A tool nothing is signed in to opens on a login menu that reads single keys:
 * a prompt pasted there is eaten or picks an option, and the session sits on
 * "Starting" with nothing said. Every string below is copied from the tool's own
 * source or binary; a tool whose words were never read has none here.
 *
 * Pure.
 */

const SIGN_IN_PROMPTS: Readonly<Record<string, readonly string[]>> = {
    // github.com/google-gemini/gemini-cli, packages/cli/src/ui/auth/
    // (AuthDialog.tsx, AuthInProgress.tsx, ApiAuthDialog.tsx) and
    // packages/core/src/code_assist/oauth2.ts for the NO_BROWSER line.
    gemini: [
        "How would you like to authenticate for this project?",
        "Waiting for authentication...",
        "Enter Gemini API Key",
        "Please visit the following URL to authorize the application"
    ],
    // github.com/openai/codex, codex-rs/tui/src/onboarding/auth.rs.
    codex: ["Sign in with ChatGPT to use Codex as part of your paid plan"],
    // Read from the Claude Code 2.1.358 binary.
    claude: ["Select login method:", "Paste code here if prompted"]
};

/** A screen as one line: these tools draw their menus in boxes and wrap them
 *  to the pane's width. */
function flatten(screen: string): string {
    return screen.replace(/[\u2500-\u257f]/g, " ").replace(/\s+/g, " ");
}

/** Whether the tool's screen is asking somebody to sign in. */
export function asksToSignIn(cli: string, screen: string): boolean {
    const prompts = SIGN_IN_PROMPTS[cli];
    if (!prompts) return false;
    const text = flatten(screen);
    return prompts.some((prompt) => text.includes(prompt));
}

/** A first prompt held back because the tool asked to sign in. */
export class SignInNeeded extends Error {
    constructor(readonly cli: string) {
        super("the agent is asking to sign in");
    }
}

/** Whether a session is still on that screen: no turn has run since it was
 *  reported. Events in the order they happened. */
export function awaitingSignIn(events: readonly { kind: string }[]): boolean {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const kind = events[index]!.kind;
        if (kind === "signin.needed") return true;
        if (kind === "prompt" || kind === "tool.start" || kind === "turn.end") return false;
    }
    return false;
}
