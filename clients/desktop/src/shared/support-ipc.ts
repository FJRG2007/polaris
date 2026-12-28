/** Get help's channels, on their own so the preload bundles nothing else. */

export const SUPPORT_IPC = {
    state: "support:state",
    changed: "support:changed",
    offer: "support:offer",
    send: "support:send",
    enter: "support:enter",
    allow: "support:allow",
    deny: "support:deny",
    pause: "support:pause",
    stop: "support:stop",
    screenSettings: "support:screen-settings",
    command: "support:command",
    event: "support:event"
} as const;
