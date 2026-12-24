/** The capabilities the share dialog has words for, as `share.capabilities.<id>`
 *  in the `components` messages. Client-safe. */
export const WORDED_CAPABILITIES: ReadonlySet<string> = new Set([
    "guest",
    "member",
    "admin",
    "view",
    "control",
    "edit",
    "respond",
    "manage"
]);
