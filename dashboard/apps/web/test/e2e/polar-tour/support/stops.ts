/**
 * Every screen the tour stops at. A stop is an address and, for the ones behind
 * a button, what to press (named by its catalog key, so it works in either
 * language) before the picture is taken.
 */

export interface Stop {
    readonly name: string;
    /** `{thread}` and `{session}` are filled with the ones the behavior tests made. */
    readonly path: string;
    /** A catalog key under `polar` of the control that opens the screen. */
    readonly press?: string;
    /** That control is behind the session's fold in its tab's strip. */
    readonly folded?: true;
    /** On a phone the screen is behind this tab of the bottom bar (a catalog
     *  key under `polar`). */
    readonly phoneTab?: string;
}

const SETTINGS = [
    "providers",
    "usage",
    "rules",
    "access",
    "knowledge",
    "permissions",
    "tools",
    "skills",
    "connectors",
    "agents",
    "memory",
    "environments",
    "local-models",
    "routing",
    "display",
    "data"
];

export const STOPS: readonly Stop[] = [
    { name: "chat-answer", path: "/polar?thread={thread}" },
    { name: "chat-new", path: "/polar?new=1" },
    { name: "chat-model-picker", path: "/polar?thread={thread}", press: "picker.title" },
    { name: "chat-compare", path: "/polar?new=1", press: "compare.open" },
    { name: "chat-plus-menu", path: "/polar?new=1", press: "plus.open" },
    { name: "voice", path: "/polar?new=1", press: "voice.call" },
    { name: "code-workbench", path: "/polar?session={session}" },
    { name: "code-session-details", path: "/polar?session={session}", press: "sessionLifecycle.details.open", folded: true },
    { name: "agents-new", path: "/polar", press: "alwaysOn.new.title", phoneTab: "phone.tabs.agents" },
    { name: "sessions", path: "/polar/sessions" },
    { name: "board", path: "/polar/board" },
    { name: "schedules", path: "/polar/scheduled" },
    { name: "review-boards", path: "/polar/reviews" },
    { name: "code-review", path: "/polar/code-review" },
    { name: "media-library", path: "/polar/artifacts" },
    ...SETTINGS.map((section) => ({ name: `settings-${section}`, path: `/polar/settings/${section}` }))
];
