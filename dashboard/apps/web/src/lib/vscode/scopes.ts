/**
 * What Polaris for VS Code may ask to be allowed to do.
 *
 * A closed list, like the CLI's and the terminal's: the chat, the commit
 * message and the completions talk to Polar (`polar.use`, and `polar.spend`
 * for the deployment's provider keys), and the Code tab reads and drives agent
 * sessions (`agents.read`, `agents.manage`). Each is narrowed again to what the
 * approving account holds, so the approval screen lists what the key will
 * really do. Growing what the extension does means growing this list.
 *
 * Client-safe: the approval screen imports it.
 */

export const VSCODE_SCOPES = ["polar.use", "polar.spend", "agents.read", "agents.manage"] as const;

export type VsCodeScope = (typeof VSCODE_SCOPES)[number];

/** Whether a string is one of the scopes the editor may ask for. */
export function isVsCodeScope(value: string): value is VsCodeScope {
    return (VSCODE_SCOPES as readonly string[]).includes(value);
}

/** How long an editor stays signed in, for the reason the CLI's sign-in lasts a year. */
export const VSCODE_TOKEN_DAYS = 365;

/** Where somebody answers an editor's request, with its code already filled in. */
export function vsCodeApprovePath(userCode: string): string {
    return `/account/vscode?code=${encodeURIComponent(userCode)}`;
}
