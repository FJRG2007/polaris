/**
 * The tabs of a Code session's terminal: the agent's own, always first, and the
 * extra shells somebody opened beside it. A tab is a number that is never reused,
 * so a closed shell's terminal is never handed to a new tab. Pure, so it is
 * asserted in a test.
 */

/** Shells one session's terminal may hold open beside the agent. */
export const SHELL_TABS_MAX = 6;

export interface ShellTabs {
    /** The open shells, in the order they were opened. */
    readonly shells: readonly number[];
    /** The tab on screen: `agent`, or a shell's number. */
    readonly active: "agent" | number;
    /** The number the next shell takes. */
    readonly next: number;
    /** A second shell kept on screen beside the active tab. */
    readonly beside?: number | null;
    /** The shell beside sits under the active one rather than at its side. */
    readonly below?: boolean;
    /** The pane somebody expanded over the other. */
    readonly expanded?: "agent" | number | null;
    /** What somebody called a shell. */
    readonly names?: Readonly<Record<number, string>>;
}

export const NO_SHELL_TABS: ShellTabs = { shells: [], active: "agent", next: 1 };

/** One more shell, brought forward; names and the one beside stay. Unchanged at the ceiling. */
export function openShellTab(tabs: ShellTabs): ShellTabs {
    if (tabs.shells.length >= SHELL_TABS_MAX) return tabs;
    return {
        ...tabs,
        shells: [...tabs.shells, tabs.next],
        active: tabs.next,
        next: tabs.next + 1,
        // A new shell is never opened behind an expanded pane.
        ...(tabs.expanded === undefined ? null : { expanded: null })
    };
}

/** A shell closed; the one before it comes forward when it was on screen. */
export function closeShellTab(tabs: ShellTabs, shell: number): ShellTabs {
    const at = tabs.shells.indexOf(shell);
    if (at === -1) return tabs;
    const shells = tabs.shells.filter((one) => one !== shell);
    const beside = tabs.beside === shell ? null : tabs.beside;
    const rest = { ...tabs, shells, ...(beside === undefined ? null : { beside }) };
    if (tabs.active !== shell) return rest;
    const active = shells[at - 1] ?? shells[at] ?? "agent";
    // What was beside is the one left: it takes the whole place.
    return active === beside ? { ...rest, active, beside: null } : { ...rest, active };
}

/** A new shell beside the active tab. Unchanged at the ceiling. */
export function splitShellTab(tabs: ShellTabs, below = false): ShellTabs {
    const opened = openShellTab(tabs);
    if (opened === tabs) return tabs;
    return { ...opened, active: tabs.active, beside: tabs.next, ...(below || tabs.below ? { below } : null) };
}

/** The longest name a shell's tab carries. */
export const SHELL_NAME_MAX = 40;

/** What a browser kept of a session's tabs, or nothing when it is not that. */
export function readShellTabs(raw: string | null): ShellTabs {
    let value: Partial<ShellTabs> | null = null;
    try {
        value = JSON.parse(raw ?? "null") as Partial<ShellTabs> | null;
    } catch {
        return NO_SHELL_TABS;
    }
    if (!value || !Array.isArray(value.shells)) return NO_SHELL_TABS;
    const shells = [...new Set<number>(value.shells)]
        .filter((one) => Number.isInteger(one) && one > 0 && one <= 999)
        .slice(0, SHELL_TABS_MAX);
    const open = (one: unknown): one is number => typeof one === "number" && shells.includes(one);
    const names: Record<number, string> = {};
    for (const shell of shells) {
        const name = value.names?.[shell];
        if (typeof name === "string" && name) names[shell] = name.slice(0, SHELL_NAME_MAX);
    }
    return {
        shells,
        active: open(value.active) ? value.active : "agent",
        next: Math.max(1, Number(value.next) || 1, ...shells.map((one) => one + 1)),
        ...(open(value.beside) ? { beside: value.beside, below: value.below === true } : null),
        names
    };
}

/**
 * The tabs to show after a reload: what the browser kept, narrowed to the
 * shells still running, with any it never knew of added. Tab numbers start at
 * 1; 0 is the floating terminal's own shell and no tab.
 */
export function restoreShellTabs(saved: ShellTabs, running: readonly number[]): ShellTabs {
    const alive = running.filter((one) => one > 0);
    const known = saved.shells.filter((one) => alive.includes(one));
    const shells = [...known, ...alive.filter((one) => !known.includes(one))];
    return readShellTabs(JSON.stringify({ ...saved, shells }));
}

/** The tabs opened before the kept ones were known, on top of them. */
export function mergeShellTabs(restored: ShellTabs, now: ShellTabs): ShellTabs {
    if (now.shells.length === 0) return restored;
    const shells = [...new Set([...restored.shells, ...now.shells])].slice(0, SHELL_TABS_MAX);
    return {
        ...restored,
        ...now,
        shells,
        names: { ...restored.names, ...now.names },
        next: Math.max(restored.next, now.next)
    };
}

/** A shell called something; an empty name gives its number back. */
export function renameShellTab(tabs: ShellTabs, shell: number, name: string): ShellTabs {
    if (!tabs.shells.includes(shell)) return tabs;
    const names = { ...tabs.names };
    const kept = name.trim().slice(0, SHELL_NAME_MAX);
    if (kept) names[shell] = kept;
    else delete names[shell];
    return { ...tabs, names };
}

/** One pane of a split taken to the whole place, or both shown again. */
export function expandPane(tabs: ShellTabs, pane: "agent" | number): ShellTabs {
    return { ...tabs, expanded: tabs.expanded === pane ? null : pane };
}

/** The panes on screen: the active tab, and the shell beside it. */
export function shellPanes(tabs: ShellTabs): readonly ("agent" | number)[] {
    const beside = tabs.beside;
    const both = typeof beside === "number" && beside !== tabs.active;
    const panes: ("agent" | number)[] = both ? [tabs.active, beside] : [tabs.active];
    const expanded = tabs.expanded;
    return expanded !== undefined && expanded !== null && panes.includes(expanded)
        ? [expanded]
        : panes;
}

/** A tab brought forward; the one beside changes places with it. */
export function showShellTab(tabs: ShellTabs, active: ShellTabs["active"]): ShellTabs {
    if (active !== tabs.beside) return { ...tabs, active };
    return { ...tabs, active, beside: typeof tabs.active === "number" ? tabs.active : null };
}
