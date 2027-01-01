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
}

export const NO_SHELL_TABS: ShellTabs = { shells: [], active: "agent", next: 1 };

/** One more shell, brought forward. Unchanged at the ceiling. */
export function openShellTab(tabs: ShellTabs): ShellTabs {
    if (tabs.shells.length >= SHELL_TABS_MAX) return tabs;
    return { shells: [...tabs.shells, tabs.next], active: tabs.next, next: tabs.next + 1 };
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
export function splitShellTab(tabs: ShellTabs): ShellTabs {
    const opened = openShellTab(tabs);
    return opened === tabs ? tabs : { ...opened, active: tabs.active, beside: tabs.next };
}

/** A tab brought forward; the one beside changes places with it. */
export function showShellTab(tabs: ShellTabs, active: ShellTabs["active"]): ShellTabs {
    if (active !== tabs.beside) return { ...tabs, active };
    return { ...tabs, active, beside: typeof tabs.active === "number" ? tabs.active : null };
}
