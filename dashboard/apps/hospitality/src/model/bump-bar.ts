/**
 * Bump bar: the physical keypad of a kitchen (Logic Controls BB9000 and KB1700,
 * Bematech and Posiflex bars, the keypad Oracle Simphony's KDS takes) is a
 * keyboard to the computer. Its buttons send ordinary keys, so the screens
 * listen for keys and map them to the few things a cook does without looking:
 * select the next or the previous ticket, bump the selected one, recall the
 * last bump, scroll. Those are the functions every bump bar offers (the bar's
 * own buttons are labelled the same: Next, Prev, Bump, Unbump, Page up/down),
 * and the number buttons that bump "ticket N" on the 10-button bars here only
 * select ticket N, so a slip of a thumb never sends food out.
 *
 * The defaults suit a plain keyboard and the factory layout of the common bars
 * (arrows, Enter, Backspace, page keys); each action takes any keys, set per
 * device. Typing is never taken: a key pressed in a field, with a modifier, or
 * while a dialog is open belongs to the page.
 *
 * Pure.
 */

export const BUMP_ACTIONS = ["next", "previous", "bump", "undo", "scrollDown", "scrollUp"] as const;
export type BumpAction = (typeof BUMP_ACTIONS)[number];

/** The keys (`KeyboardEvent.key`) of each action. */
export type KeyMap = Readonly<Record<BumpAction, readonly string[]>>;

export const DEFAULT_KEY_MAP: KeyMap = {
    next: ["ArrowRight"],
    previous: ["ArrowLeft"],
    bump: ["Enter"],
    undo: ["Backspace"],
    scrollDown: ["PageDown", "ArrowDown"],
    scrollUp: ["PageUp", "ArrowUp"]
};

/** The most keys one action takes. */
const MOST_KEYS = 4;

/** Keys that are never assignable: they belong to the browser and the page. */
const RESERVED = [
    "Tab",
    "Escape",
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "CapsLock",
    "F5",
    "F11",
    "F12",
    "Dead",
    "Unidentified",
    "Process"
];

/** Whether a key may be given to an action. */
export function assignable(key: string): boolean {
    return key.length > 0 && key.length <= 24 && !RESERVED.includes(key);
}

/** Where an action that lost every key looks for one: its defaults, then the function keys a bar can be set to send. */
const SPARE_KEYS = ["F1", "F2", "F3", "F4", "F6", "F7", "F8", "F9", "F10"];

/**
 * A stored key map read safely: an action with nothing readable has its
 * defaults, and a key serves one action only, the first to claim it (`first`
 * claims before the others, so a key just given to an action stays with it).
 * An action left with no key by that gets one back, so none is ever
 * unreachable.
 */
export function readKeyMap(raw: unknown, first?: BumpAction): KeyMap {
    const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const taken = new Set<string>();
    const out = {} as Record<BumpAction, readonly string[]>;
    const claim = (action: BumpAction) => {
        const value = stored[action];
        const own = Array.isArray(value)
            ? value.filter((k): k is string => typeof k === "string" && assignable(k))
            : [];
        out[action] = [...new Set(own)].filter((k) => !taken.has(k)).slice(0, MOST_KEYS);
        for (const k of out[action]) taken.add(k);
    };
    const order = first ? [first, ...BUMP_ACTIONS.filter((a) => a !== first)] : [...BUMP_ACTIONS];
    for (const action of order) claim(action);
    for (const action of BUMP_ACTIONS) {
        if (out[action].length > 0) continue;
        const own = DEFAULT_KEY_MAP[action].filter((k) => !taken.has(k));
        const spare = SPARE_KEYS.find((k) => !taken.has(k));
        out[action] = own.length > 0 ? own : spare ? [spare] : [];
        for (const k of out[action]) taken.add(k);
    }
    return out;
}

/** `map` with `key` given to `action`, and taken from any other action that had it. */
export function assignKey(map: KeyMap, action: BumpAction, key: string): KeyMap {
    if (!assignable(key)) return map;
    const out = {} as Record<BumpAction, readonly string[]>;
    for (const a of BUMP_ACTIONS)
        out[a] =
            a === action
                ? [...new Set([...map[a], key])].slice(-MOST_KEYS)
                : map[a].filter((k) => k !== key);
    return readKeyMap(out, action);
}

/** `map` with one action put back to its default keys (taken from whoever holds them now). */
export function resetAction(map: KeyMap, action: BumpAction): KeyMap {
    const out = {} as Record<BumpAction, readonly string[]>;
    for (const a of BUMP_ACTIONS) out[a] = a === action ? DEFAULT_KEY_MAP[action] : map[a];
    return readKeyMap(out, action);
}

export interface KeyPress {
    readonly key: string;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly repeat?: boolean;
}

/** Where the key landed: what had focus. */
export interface KeyTarget {
    /** Lowercase tag name. */
    readonly tag: string;
    readonly editable: boolean;
    readonly role?: string | null;
}

const TEXT_TAGS = ["input", "textarea", "select"];
const TEXT_ROLES = ["textbox", "combobox", "listbox", "searchbox", "spinbutton", "slider"];
/** Elements that act on Enter and Space themselves. */
const ACTIVATES = ["button", "a", "summary"];
const ACTIVATING_ROLES = ["button", "menuitem", "link", "option", "switch", "checkbox", "tab"];

export type Pressed =
    | { readonly type: BumpAction }
    /** The Nth ticket (0-based), from the number buttons. */
    | { readonly type: "pick"; readonly index: number }
    | null;

/**
 * What a key press means to the screen, or null when it is not the bump bar's:
 * typing in a field, a modifier held, a dialog open, a held key repeating a
 * bump, or Enter on a button that handles it itself.
 */
export function pressed(
    map: KeyMap,
    event: KeyPress,
    target: KeyTarget | null,
    dialogOpen: boolean
): Pressed {
    if (dialogOpen || event.ctrlKey || event.altKey || event.metaKey) return null;
    if (
        target &&
        (target.editable ||
            TEXT_TAGS.includes(target.tag) ||
            (target.role && TEXT_ROLES.includes(target.role)))
    )
        return null;
    const action = BUMP_ACTIONS.find((a) => map[a].includes(event.key));
    if (action) {
        // A held key must not bump or recall a second ticket; moving and scrolling may repeat.
        if (event.repeat && (action === "bump" || action === "undo")) return null;
        // Enter and Space are what a focused button does: not a second bump on top of it.
        if (
            (event.key === "Enter" || event.key === " ") &&
            target &&
            (ACTIVATES.includes(target.tag) ||
                (target.role && ACTIVATING_ROLES.includes(target.role)))
        )
            return null;
        return { type: action };
    }
    // The number buttons of a 10-key bar: 1..9 then 0 are tickets 1..10, unless a digit was given to an action.
    if (/^[0-9]$/.test(event.key) && !event.repeat)
        return { type: "pick", index: event.key === "0" ? 9 : Number(event.key) - 1 };
    return null;
}

/** The ticket selected after a move: `delta` along the list, never off either end; none selected starts at the first (or last). */
export function moveSelection(
    ids: readonly string[],
    selected: string | null,
    delta: 1 | -1
): string | null {
    if (ids.length === 0) return null;
    const at = selected === null ? -1 : ids.indexOf(selected);
    if (at === -1) return ids[delta === 1 ? 0 : ids.length - 1]!;
    return ids[Math.min(ids.length - 1, Math.max(0, at + delta))]!;
}

/** What is selected once `bumped` leaves the list: the ticket that takes its place, else the one before, else none. */
export function selectionAfter(ids: readonly string[], bumped: string): string | null {
    const at = ids.indexOf(bumped);
    if (at === -1) return null;
    return ids[at + 1] ?? ids[at - 1] ?? null;
}

/** A key as the keys dialog shows it. */
export function keyName(key: string): string {
    if (key === " ") return "Space";
    return key.length === 1 ? key.toUpperCase() : key;
}
