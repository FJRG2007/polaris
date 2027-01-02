/**
 * What can be asked of Polar about the thing a screen shows: a game server, an
 * automation, a project. One list per kind of record, used by the button in
 * that screen's header and by the empty chat beside it, so both offer the same
 * things and a new kind of record is one entry here. Client-safe.
 */

/** The kinds of record (`PageContext.record.kind`) with asks of their own. */
export const ASK_GROUPS = {
    "game server": "game",
    "installed app": "app",
    automation: "automation",
    "deploy project": "project",
    server: "server"
} as const;

export type AskGroup = (typeof ASK_GROUPS)[keyof typeof ASK_GROUPS];

export interface ScreenAsk {
    /** Its words, under `polar.here.asks.<group>.<key>`. */
    readonly key: string;
    /** Complete as it is: sent at once. Otherwise it is typed for the person to finish. */
    readonly send: boolean;
    /** Changes something, so only offered to somebody who may. */
    readonly manage?: boolean;
}

export const SCREEN_ASKS: Readonly<Record<AskGroup, readonly ScreenAsk[]>> = {
    game: [
        { key: "status", send: true },
        { key: "problems", send: true },
        { key: "backup", send: true, manage: true },
        { key: "restart", send: true, manage: true },
        { key: "announce", send: false, manage: true }
    ],
    app: [
        { key: "status", send: true },
        { key: "problems", send: true },
        { key: "explain", send: true }
    ],
    automation: [
        { key: "explain", send: true },
        { key: "improve", send: true, manage: true },
        { key: "fix", send: true, manage: true },
        { key: "change", send: false, manage: true }
    ],
    project: [
        { key: "status", send: true },
        { key: "problems", send: true },
        { key: "deploy", send: true, manage: true },
        { key: "domain", send: false, manage: true }
    ],
    server: [
        { key: "status", send: true },
        { key: "space", send: true },
        { key: "updates", send: true }
    ]
};

/** The group a record's kind belongs to, or null when it has none. */
export function askGroupOf(kind: string | null | undefined): AskGroup | null {
    return kind && Object.hasOwn(ASK_GROUPS, kind)
        ? ASK_GROUPS[kind as keyof typeof ASK_GROUPS]
        : null;
}

/** What to offer about a record of this kind to somebody who may, or may not, change it. */
export function asksFor(kind: string | null | undefined, canManage: boolean): readonly ScreenAsk[] {
    const group = askGroupOf(kind);
    return group ? SCREEN_ASKS[group].filter((ask) => canManage || !ask.manage) : [];
}
