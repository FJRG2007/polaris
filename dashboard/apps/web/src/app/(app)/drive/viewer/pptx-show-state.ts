/**
 * What the keys of a presented .pptx do, and where the show is.
 *
 * The keys are the ones PowerPoint's slide show answers, which is also what a
 * presenter remote sends: it is a keyboard that only knows PageUp/PageDown or
 * the arrows, F5, Escape and "." or "B".
 */

export type ShowCommand =
    | { readonly kind: "next" | "previous" | "first" | "last" | "black" | "white" | "laser" }
    | { readonly kind: "digit"; readonly digit: string }
    /** Enter: the typed slide number if there is one, else the next slide. */
    | { readonly kind: "enter" }
    /** A key that must not reach the browser and does nothing: F5 while
     *  presenting would reload the page. */
    | { readonly kind: "none" };

export interface ShowState {
    /** Counted from 0; the total is the end screen. */
    readonly index: number;
    readonly blank: "black" | "white" | null;
    /** A slide number being typed. */
    readonly typed: string;
    readonly laser: boolean;
}

export interface ShowKey {
    readonly key: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
}

const NEXT = new Set(["ArrowRight", "ArrowDown", "PageDown", " ", "n", "N"]);
const PREVIOUS = new Set(["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"]);

/** The command a press is, or null for one the show leaves alone. */
export function showCommand(event: ShowKey): ShowCommand | null {
    const { key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return null;
    if (/^[0-9]$/.test(key)) return { kind: "digit", digit: key };
    if (key === "Enter") return { kind: "enter" };
    if (key === "F5") return { kind: "none" };
    if (key === " " && event.shiftKey) return { kind: "previous" };
    if (NEXT.has(key)) return { kind: "next" };
    if (PREVIOUS.has(key)) return { kind: "previous" };
    if (key === "Home") return { kind: "first" };
    if (key === "End") return { kind: "last" };
    if (key === "b" || key === "B" || key === ".") return { kind: "black" };
    if (key === "w" || key === "W" || key === ",") return { kind: "white" };
    if (key === "l" || key === "L") return { kind: "laser" };
    return null;
}

/** Half of a press, or a key the browser and the dialog answer themselves. */
const NOT_A_PRESS = new Set(["Shift", "AltGraph", "CapsLock", "NumLock", "Tab", "Escape"]);

/** Whether a press on the end screen leaves the show: any key but a way back. */
export function leavesEnd(event: ShowKey, command: ShowCommand | null): boolean {
    if (command) return !["previous", "first", "none"].includes(command.kind);
    return !event.ctrlKey && !event.metaKey && !event.altKey && !NOT_A_PRESS.has(event.key);
}

export function startShow(index: number, total: number): ShowState {
    return { index: Math.min(Math.max(index, 0), total - 1), blank: null, typed: "", laser: false };
}

/** Where a command takes the show, or "exit" when it leaves it. */
export function stepShow(
    state: ShowState,
    command: ShowCommand,
    total: number
): ShowState | "exit" {
    if (command.kind === "none") return state;
    if (command.kind === "laser") return { ...state, laser: !state.laser };
    if (command.kind === "digit")
        return { ...state, typed: (state.typed + command.digit).slice(-4) };
    if (command.kind === "black" || command.kind === "white")
        return { ...state, typed: "", blank: state.blank === command.kind ? null : command.kind };
    const at: ShowState = { ...state, typed: "" };
    if (command.kind === "enter" && state.typed)
        return {
            ...at,
            blank: null,
            index: Math.min(Math.max(Number(state.typed) - 1, 0), total - 1)
        };
    if (command.kind === "first") return { ...at, blank: null, index: 0 };
    if (command.kind === "last") return { ...at, blank: null, index: total - 1 };
    // A blanked screen comes back to the slide it left, as in PowerPoint.
    if (state.blank) return { ...at, blank: null };
    if (command.kind === "previous") return { ...at, index: Math.max(state.index - 1, 0) };
    return state.index >= total ? "exit" : { ...at, index: state.index + 1 };
}
