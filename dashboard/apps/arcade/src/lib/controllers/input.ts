/**
 * The one way Games reads a controller. Every consumer goes through here, so a
 * pad is read the same way and the player's remapping applies to every game.
 *
 * Public API:
 *
 *   readPads(settings)  -> Pad[]   every connected controller, now (call it each frame)
 *   normalizePad(raw, settings, state?) -> Pad   one `Gamepad` (or a look-alike)
 *   Pad.buttons[17]     0..1 by W3C standard index, remapped
 *   Pad.axes[4]         left x, left y, right x, right y, -1..1
 *   Pad.actions         booleans: confirm, back, up, down, left, right (d-pad or
 *                       left stick), start, select. A game triggers on the edge.
 *   Pad.family          for labels: `buttonLabel(family, index)` (profiles.ts)
 *
 * In a React screen the reader's settings come from `useControllerSettings()`
 * (client.ts). Menus use `actions`; gameplay uses standard indexes, which keep
 * their position on every family.
 *
 * A pad the browser knows reports `mapping: "standard"` (W3C Gamepad API) and is
 * passed through. One it does not know is read by the generic fallback, and the
 * player can remap whatever lands in the wrong place. A pad with a negative
 * `index` is the on-screen phone pad, which is never remapped.
 *
 * Kept free of dependencies: the New York engine bundles it too.
 */

import { BUTTON_COUNT, detectFamily, FAMILIES, menuButtons, padName, type Family } from "./profiles";

export * from "./profiles";

/** How far the left stick goes before it is a direction in a menu. */
const STICK_DIRECTION = 0.6;

/** Per family, `target button -> the button on the pad that now does it`. */
export type Remap = Readonly<Record<string, number>>;
export interface ControllerSettings {
    families: Partial<Record<Family, Remap>>;
}

export const DEFAULT_SETTINGS: ControllerSettings = { families: {} };

export interface RawPad {
    id?: string;
    index?: number;
    connected?: boolean;
    mapping?: string;
    axes?: ArrayLike<number>;
    buttons?: ArrayLike<{ pressed?: boolean; value?: number } | number>;
}

type Action = "confirm" | "back" | "up" | "down" | "left" | "right" | "start" | "select";

export interface Pad {
    id: string;
    index: number;
    name: string;
    family: Family;
    /** Whether the browser recognized its layout. */
    standard: boolean;
    axes: number[];
    buttons: number[];
    actions: Record<Action, boolean>;
}

/** What a pad with no mapping needs remembered from one read to the next. */
export interface PadState {
    restSeen?: [boolean, boolean];
}

function axis(value: unknown): number {
    return Number.isFinite(value) ? Math.max(-1, Math.min(1, value as number)) : 0;
}

export function buttonAmount(button: unknown): number {
    if (typeof button === "number") return Math.max(0, Math.min(1, button));
    const read = button as { pressed?: boolean; value?: number } | undefined;
    if (Number.isFinite(read?.value)) return Math.max(0, Math.min(1, read!.value!));
    return read?.pressed ? 1 : 0;
}

/** Whether a pad can drive a game at all. */
export function usablePad(pad: RawPad | null | undefined): boolean {
    if (!pad?.connected) return false;
    if (pad.mapping === "standard") return true;
    return (pad.axes?.length ?? 0) >= 2 && (pad.buttons?.length ?? 0) >= 4;
}

/**
 * The pad as the standard layout, before any remapping. A pad with no mapping
 * keeps the face, shoulder, Back, Start and stick buttons where most of them put
 * them (0-11), takes the right stick from axes 3/4 when there are six or more (2
 * and 5 are then its analog triggers) and from 2/3 otherwise, and reads the d-pad
 * from a hat on the last two axes when it has no d-pad buttons. A trigger axis
 * rests at -1, but some browsers report 0 until it is first touched, so it counts
 * only once it has been seen at rest.
 */
export function standardLayout(
    pad: RawPad | null | undefined,
    state: PadState = {}
): { standard: boolean; axes: number[]; buttons: number[] } {
    const axes = pad?.axes ?? [];
    const raw = pad?.buttons;
    const values = Array.from({ length: BUTTON_COUNT }, (_, i) => buttonAmount(raw?.[i]));
    if (pad?.mapping === "standard") {
        return {
            standard: true,
            axes: [axis(axes[0]), axis(axes[1]), axis(axes[2]), axis(axes[3])],
            buttons: values
        };
    }
    const wide = axes.length >= 6;
    const right = wide ? 3 : 2;
    if (wide) {
        state.restSeen ??= [false, false];
        [2, 5].forEach((index, side) => {
            const value = axis(axes[index]);
            if (value < -0.9) state.restSeen![side] = true;
            if (state.restSeen![side])
                values[6 + side] = Math.max(values[6 + side]!, (value + 1) / 2);
        });
    }
    if ((raw?.length ?? 0) < 13 && axes.length >= (wide ? 8 : 6)) {
        const hx = axis(axes[axes.length - 2]);
        const hy = axis(axes[axes.length - 1]);
        values[12] = hy < -0.5 ? 1 : 0;
        values[13] = hy > 0.5 ? 1 : 0;
        values[14] = hx < -0.5 ? 1 : 0;
        values[15] = hx > 0.5 ? 1 : 0;
    }
    return {
        standard: false,
        axes: [axis(axes[0]), axis(axes[1]), axis(axes[right]), axis(axes[right + 1])],
        buttons: values
    };
}

export function applyRemap(buttons: readonly number[], remap: Remap | undefined): number[] {
    return buttons.map((value, target) => {
        const source = remap?.[target];
        return source === undefined ? value : (buttons[source] ?? 0);
    });
}

export function normalizePad(
    pad: RawPad,
    settings: ControllerSettings = DEFAULT_SETTINGS,
    state?: PadState
): Pad {
    const id = String(pad.id ?? "");
    const index = pad.index ?? 0;
    const layout = standardLayout(pad, state);
    const phone = index < 0;
    const family = phone ? "generic" : detectFamily(id);
    const buttons = phone ? layout.buttons : applyRemap(layout.buttons, settings.families[family]);
    const down = (i: number) => buttons[i]! > 0.5;
    const [x = 0, y = 0] = layout.axes;
    const menu = menuButtons(family);
    return {
        id,
        index,
        name: padName(id),
        family,
        standard: layout.standard,
        axes: layout.axes,
        buttons,
        actions: {
            confirm: down(menu.confirm),
            back: down(menu.back),
            up: down(12) || y < -STICK_DIRECTION,
            down: down(13) || y > STICK_DIRECTION,
            left: down(14) || x < -STICK_DIRECTION,
            right: down(15) || x > STICK_DIRECTION,
            start: down(9),
            select: down(8)
        }
    };
}

const states = new Map<string, PadState>();

export function readPads(settings: ControllerSettings = DEFAULT_SETTINGS): Pad[] {
    // Some browsers expose the API and refuse it through Permissions Policy
    try {
        if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function")
            return [];
        return Array.from(navigator.getGamepads())
            .filter((pad): pad is Gamepad => usablePad(pad))
            .map((pad) => {
                const key = `${pad.index}:${pad.id}`;
                const state = states.get(key) ?? {};
                states.set(key, state);
                return normalizePad(pad, settings, state);
            });
    } catch {
        return [];
    }
}

/** Settings from anywhere (a cache, a message), keeping only what is well formed. */
export function sanitizeSettings(raw: unknown): ControllerSettings {
    const families: Partial<Record<Family, Remap>> = {};
    const source = (raw as { families?: unknown } | null | undefined)?.families;
    if (!source || typeof source !== "object") return { families };
    for (const family of FAMILIES) {
        const entries = Object.entries(
            (source as Record<string, object | undefined>)[family] ?? {}
        ).filter(
            ([target, from]) =>
                /^(?:\d|1[0-6])$/.test(target) &&
                Number.isInteger(from) &&
                (from as number) >= 0 &&
                (from as number) < BUTTON_COUNT
        );
        if (entries.length) families[family] = Object.fromEntries(entries) as Remap;
    }
    return { families };
}

/**
 * "Press the button you want for `target`": the pad's button `source` now does
 * it, and whatever `source` did moves to the button `target` had, so no action is
 * ever left without one.
 */
export function assignButton(
    settings: ControllerSettings,
    family: Family,
    target: number,
    source: number
): ControllerSettings {
    const map = Array.from(
        { length: BUTTON_COUNT },
        (_, i) => settings.families[family]?.[i] ?? i
    );
    const other = map.indexOf(source);
    if (other >= 0) map[other] = map[target]!;
    map[target] = source;
    const changed = map.flatMap((from, i) => (from === i ? [] : [[String(i), from] as const]));
    const families = { ...settings.families };
    if (changed.length) families[family] = Object.fromEntries(changed);
    else delete families[family];
    return { families };
}

export function resetFamily(settings: ControllerSettings, family: Family): ControllerSettings {
    const families = { ...settings.families };
    delete families[family];
    return { families };
}
