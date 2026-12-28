/**
 * The one place a party game reads buttons: a keyboard or a gamepad becomes a
 * few abstract actions. A screen never looks at a key code or a button number,
 * so a controller's own mapping plugs in by passing another `InputMapping`.
 */

export type InputAction = "up" | "down" | "left" | "right" | "confirm" | "back";

export interface InputMapping {
    /** Standard gamepad button numbers. */
    readonly buttons: Readonly<Record<number, InputAction>>;
    /** `KeyboardEvent.key` values. */
    readonly keys: Readonly<Record<string, InputAction>>;
}

export const DEFAULT_MAPPING: InputMapping = {
    buttons: { 0: "confirm", 1: "back", 12: "up", 13: "down", 14: "left", 15: "right" },
    // Enter and space already press the focused button on their own
    keys: {
        ArrowUp: "up",
        ArrowDown: "down",
        ArrowLeft: "left",
        ArrowRight: "right",
        w: "up",
        s: "down",
        a: "left",
        d: "right",
        W: "up",
        S: "down",
        A: "left",
        D: "right",
        Escape: "back",
        // What some television remotes send for their Back button
        GoBack: "back",
        BrowserBack: "back"
    }
};

/** How far a stick has to lean to count as a direction. */
const LEAN = 0.6;

/** The actions a gamepad is holding down right now. */
export function padActions(
    pad: { buttons: readonly { pressed: boolean }[]; axes: readonly number[] },
    mapping: InputMapping = DEFAULT_MAPPING
): Set<InputAction> {
    const held = new Set<InputAction>();
    for (const [button, action] of Object.entries(mapping.buttons))
        if (pad.buttons[Number(button)]?.pressed) held.add(action);
    const [x = 0, y = 0] = pad.axes;
    if (x <= -LEAN) held.add("left");
    if (x >= LEAN) held.add("right");
    if (y <= -LEAN) held.add("up");
    if (y >= LEAN) held.add("down");
    return held;
}

export interface Box {
    readonly x: number;
    readonly y: number;
}

/** Which box a direction leads to from `from`: the nearest one that way, one
 *  straight ahead counting as nearer than one off to the side. */
export function nextBox(
    boxes: readonly Box[],
    from: number,
    direction: "up" | "down" | "left" | "right"
): number | null {
    const start = boxes[from];
    if (!start) return boxes.length ? 0 : null;
    let best: number | null = null;
    let bestScore = Infinity;
    for (const [index, box] of boxes.entries()) {
        const dx = box.x - start.x;
        const dy = box.y - start.y;
        const ahead = { up: -dy, down: dy, left: -dx, right: dx }[direction];
        if (index === from || ahead <= 1) continue;
        const aside = direction === "up" || direction === "down" ? Math.abs(dx) : Math.abs(dy);
        const score = ahead + aside * 3;
        if (score < bestScore) {
            best = index;
            bestScore = score;
        }
    }
    return best;
}
