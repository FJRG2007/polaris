/**
 * Environment a tool needs to start and stay up on a machine nobody is sitting
 * at, beyond what its catalog entry says.
 */
const QUIRK_ENV: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    // https://aider.chat/docs/config/options.html: no update offer, release
    // notes page or analytics question on the first screen.
    aider: {
        AIDER_CHECK_UPDATE: "false",
        AIDER_SHOW_RELEASE_NOTES: "false",
        AIDER_ANALYTICS_DISABLE: "true"
    },
    // https://goose-docs.ai/docs/guides/goose-cli-commands: a container has no
    // system keyring, so credentials come from the environment.
    goose: { GOOSE_DISABLE_KEYRING: "1" }
};

export function cliQuirkEnv(cliId: string): Readonly<Record<string, string>> {
    return QUIRK_ENV[cliId] ?? {};
}

/** Claude Code exits at start when asked to skip permissions as root. */
// i18n-ignore stored with the session and said in the reader's words by lib/agents/words.ts
export const ROOT_ASKS_NOTE =
    "This server signs in as root, and Claude Code does not skip its permission checks as root, so it asks before it acts. Answer it here.";
