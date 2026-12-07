/**
 * Touch on the remote screen, as a pure state machine: fingers in, mouse
 * actions and a zoom out. The session screen feeds it touch points in the
 * stage's own pixels and turns what comes back into events for the engine.
 *
 * Two ways to drive the pointer, after Guacamole's touchscreen and touchpad
 * modes:
 * - direct: the pointer is where the finger is. Tap clicks, a long press is a
 *   right click, and a finger moved past the slop drags with the left button.
 * - trackpad: the screen is a touchpad. A finger moves a cursor shown on the
 *   stage, a tap clicks where the cursor is, a long press or a two-finger tap
 *   is a right click, and tap-then-drag holds the left button down.
 *
 * Two fingers scroll while the desktop is fitted, and pinch to zoom; once it is
 * zoomed in they pan and pinch it, as the Microsoft web client does.
 */

export interface Point {
    readonly x: number;
    readonly y: number;
}

export interface Size {
    readonly width: number;
    readonly height: number;
}

/** A CSS `translate(x, y) scale(zoom)` with its origin at the top left. */
export interface View {
    readonly zoom: number;
    readonly x: number;
    readonly y: number;
}

export type TouchMode = "direct" | "trackpad";

/** 0 left, 1 middle, 2 right, as `MouseEvent.button` numbers them. */
export type Button = 0 | 1 | 2;

export type GestureOutput =
    | { readonly kind: "move"; readonly at: Point }
    | { readonly kind: "down"; readonly at: Point; readonly button: Button }
    | { readonly kind: "up"; readonly at: Point; readonly button: Button }
    | { readonly kind: "wheel"; readonly at: Point; readonly dx: number; readonly dy: number }
    | { readonly kind: "view"; readonly view: View }
    | { readonly kind: "cursor"; readonly at: Point };

export const FITTED: View = { zoom: 1, x: 0, y: 0 };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
/** How far a finger may wander and still be a tap, in CSS pixels. */
export const TAP_SLOP = 10;
export const LONG_PRESS_MS = 500;
/** A second tap this soon after a tap starts a drag in trackpad mode. */
export const TAP_DRAG_MS = 300;

type Phase =
    | { readonly kind: "idle" }
    /** One finger down, not yet a tap, a press or a drag. */
    | { readonly kind: "pending"; readonly start: Point; readonly last: Point; readonly at: number; readonly armed: boolean }
    | { readonly kind: "dragging"; readonly last: Point }
    | {
          readonly kind: "two";
          readonly at: number;
          readonly distance: number;
          readonly center: Point;
          readonly last: Point;
          readonly view: View;
          readonly gesture: "undecided" | "scroll" | "zoom";
      }
    /** The gesture already did its thing; wait for every finger to lift. */
    | { readonly kind: "spent" };

export interface GestureState {
    readonly mode: TouchMode;
    readonly size: Size;
    readonly view: View;
    /** The trackpad cursor, in stage pixels. */
    readonly cursor: Point;
    /** When the last trackpad tap ended, for tap-then-drag. */
    readonly lastTap: number;
    readonly phase: Phase;
}

export interface Step {
    readonly state: GestureState;
    readonly out: readonly GestureOutput[];
}

export function initialGesture(mode: TouchMode, size: Size, view: View = FITTED): GestureState {
    return { mode, size, view: clampView(view, size), cursor: { x: size.width / 2, y: size.height / 2 }, lastTap: -Infinity, phase: { kind: "idle" } };
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Zoom within bounds, and never a gap between the desktop and the stage's edge. */
export function clampView(view: View, size: Size): View {
    const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, MIN_ZOOM, MAX_ZOOM);
    return {
        zoom,
        x: clamp(view.x, size.width * (1 - zoom), 0),
        y: clamp(view.y, size.height * (1 - zoom), 0)
    };
}

/** Zoom by `factor`, keeping what is under `point` under it. */
export function zoomAt(view: View, point: Point, factor: number, size: Size): View {
    const zoom = clamp(view.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = zoom / view.zoom;
    return clampView({ zoom, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }, size);
}

export function panBy(view: View, dx: number, dy: number, size: Size): View {
    return clampView({ zoom: view.zoom, x: view.x + dx, y: view.y + dy }, size);
}

/** The stage keeps its view and cursor inside a new size, as when the phone turns. */
export function resized(state: GestureState, size: Size): GestureState {
    return {
        ...state,
        size,
        view: clampView(state.view, size),
        cursor: { x: clamp(state.cursor.x, 0, size.width), y: clamp(state.cursor.y, 0, size.height) }
    };
}

export function withMode(state: GestureState, mode: TouchMode): GestureState {
    return { ...state, mode, phase: { kind: "idle" } };
}

export function withView(state: GestureState, view: View): GestureState {
    return { ...state, view: clampView(view, state.size) };
}

function click(at: Point, button: Button): GestureOutput[] {
    return [
        { kind: "move", at },
        { kind: "down", at, button },
        { kind: "up", at, button }
    ];
}

function twoFingers(state: GestureState, a: Point, b: Point, now: number): GestureState {
    const center = middle(a, b);
    return { ...state, phase: { kind: "two", at: now, distance: distance(a, b), center, last: center, view: state.view, gesture: "undecided" } };
}

/** Fingers touched down; `touches` is every finger now on the glass. */
export function touchStart(state: GestureState, touches: readonly Point[], now: number): Step {
    const phase = state.phase;
    if (touches.length === 1 && phase.kind === "idle") {
        const [at] = touches;
        const armed = state.mode === "trackpad" && now - state.lastTap <= TAP_DRAG_MS;
        return { state: { ...state, phase: { kind: "pending", start: at, last: at, at: now, armed } }, out: [] };
    }
    if (touches.length === 2 && (phase.kind === "pending" || phase.kind === "dragging" || phase.kind === "idle")) {
        // A drag the second finger interrupts lets go of the button first.
        const out: GestureOutput[] = phase.kind === "dragging" ? [{ kind: "up", at: pointerAt(state, phase.last), button: 0 }] : [];
        return { state: twoFingers(state, touches[0], touches[1], now), out };
    }
    // A third finger, or one landing on a gesture that is over: nothing more happens.
    return { state: { ...state, phase: phase.kind === "idle" && touches.length === 0 ? phase : { kind: "spent" } }, out: [] };
}

/** Where the remote pointer is for a finger at `finger`: the finger, or the trackpad cursor. */
function pointerAt(state: GestureState, finger: Point): Point {
    return state.mode === "trackpad" ? state.cursor : finger;
}

export function touchMove(state: GestureState, touches: readonly Point[]): Step {
    const phase = state.phase;
    if (phase.kind === "pending" && touches.length === 1) {
        const [at] = touches;
        if (state.mode === "trackpad") {
            const cursor = {
                x: clamp(state.cursor.x + at.x - phase.last.x, 0, state.size.width),
                y: clamp(state.cursor.y + at.y - phase.last.y, 0, state.size.height)
            };
            const moved = { ...state, cursor };
            const out: GestureOutput[] = [{ kind: "cursor", at: cursor }];
            if (phase.armed && distance(at, phase.start) > TAP_SLOP) {
                // Tap, then drag: the left button is held from where the cursor was.
                return { state: { ...moved, phase: { kind: "dragging", last: at } }, out: [{ kind: "down", at: state.cursor, button: 0 }, ...out, { kind: "move", at: cursor }] };
            }
            return { state: { ...moved, phase: { ...phase, last: at } }, out: [...out, { kind: "move", at: cursor }] };
        }
        if (distance(at, phase.start) <= TAP_SLOP) return { state: { ...state, phase: { ...phase, last: at } }, out: [] };
        return {
            state: { ...state, phase: { kind: "dragging", last: at } },
            out: [{ kind: "move", at: phase.start }, { kind: "down", at: phase.start, button: 0 }, { kind: "move", at }]
        };
    }
    if (phase.kind === "dragging" && touches.length === 1) {
        const [at] = touches;
        if (state.mode !== "trackpad") return { state: { ...state, phase: { kind: "dragging", last: at } }, out: [{ kind: "move", at }] };
        const cursor = {
            x: clamp(state.cursor.x + at.x - phase.last.x, 0, state.size.width),
            y: clamp(state.cursor.y + at.y - phase.last.y, 0, state.size.height)
        };
        return { state: { ...state, cursor, phase: { kind: "dragging", last: at } }, out: [{ kind: "cursor", at: cursor }, { kind: "move", at: cursor }] };
    }
    if (phase.kind === "two" && touches.length === 2) return twoMove(state, phase, touches[0], touches[1]);
    return { state, out: [] };
}

function twoMove(state: GestureState, phase: Extract<Phase, { kind: "two" }>, a: Point, b: Point): Step {
    const center = middle(a, b);
    const spread = distance(a, b);
    let gesture = phase.gesture;
    if (gesture === "undecided") {
        const stretch = Math.abs(spread - phase.distance);
        const travel = distance(center, phase.center);
        if (Math.max(stretch, travel) <= TAP_SLOP) return { state: { ...state, phase: { ...phase, last: center } }, out: [] };
        // Fingers spreading or closing more than they travel pinch; a zoomed-in desktop pans either way.
        gesture = stretch > travel || state.view.zoom > MIN_ZOOM ? "zoom" : "scroll";
    }
    if (gesture === "scroll") {
        // Content follows the finger, as a phone scrolls: up the glass is down the page.
        const at = state.mode === "trackpad" ? state.cursor : phase.center;
        const out: GestureOutput[] = [{ kind: "wheel", at, dx: phase.last.x - center.x, dy: phase.last.y - center.y }];
        return { state: { ...state, phase: { ...phase, gesture, last: center } }, out };
    }
    const factor = phase.distance > 0 ? spread / phase.distance : 1;
    const zoomed = zoomAt(phase.view, phase.center, factor, state.size);
    const view = panBy(zoomed, center.x - phase.center.x, center.y - phase.center.y, state.size);
    return { state: { ...state, view, phase: { ...phase, gesture, last: center } }, out: [{ kind: "view", view }] };
}

/** Fingers lifted; `touches` is every finger still on the glass. */
export function touchEnd(state: GestureState, touches: readonly Point[], now: number): Step {
    const phase = state.phase;
    const settled = (next: GestureState): GestureState => ({ ...next, phase: touches.length === 0 ? { kind: "idle" } : { kind: "spent" } });
    if (phase.kind === "pending") {
        if (state.mode === "trackpad") {
            // A finger that wandered only moved the cursor.
            if (distance(phase.last, phase.start) > TAP_SLOP) return { state: settled(state), out: [] };
            return { state: settled({ ...state, lastTap: now }), out: click(state.cursor, 0) };
        }
        return { state: settled(state), out: click(phase.start, 0) };
    }
    if (phase.kind === "dragging") return { state: settled(state), out: [{ kind: "up", at: pointerAt(state, phase.last), button: 0 }] };
    if (phase.kind === "two") {
        // Two fingers that barely moved and lifted quickly are a right click.
        const tapped = phase.gesture === "undecided" && now - phase.at < LONG_PRESS_MS;
        return { state: settled(state), out: tapped ? click(pointerAt(state, phase.center), 2) : [] };
    }
    return { state: settled(state), out: [] };
}

/** The long-press clock: call it while a finger is down, once `LONG_PRESS_MS` may have passed. */
export function touchHeld(state: GestureState, now: number): Step {
    const phase = state.phase;
    if (phase.kind !== "pending" || phase.armed || now - phase.at < LONG_PRESS_MS) return { state, out: [] };
    if (distance(phase.last, phase.start) > TAP_SLOP) return { state, out: [] };
    return { state: { ...state, phase: { kind: "spent" } }, out: click(pointerAt(state, phase.start), 2) };
}

/** A gesture the browser cancelled (a call, a system swipe) lets go of anything it held. */
export function touchCancel(state: GestureState): Step {
    const phase = state.phase;
    const out: GestureOutput[] = phase.kind === "dragging" ? [{ kind: "up", at: pointerAt(state, phase.last), button: 0 }] : [];
    return { state: { ...state, phase: { kind: "idle" } }, out };
}

/** A point on the stage, in the desktop's own unzoomed stage pixels. */
export function unzoom(view: View, at: Point): Point {
    return { x: (at.x - view.x) / view.zoom, y: (at.y - view.y) / view.zoom };
}
