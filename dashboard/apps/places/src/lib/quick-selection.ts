/**
 * Presses collected to run together: held with Ctrl or Cmd, or by a long press
 * on a phone, instead of running one at a time.
 *
 * Pure and client-safe.
 */

import type { DeviceAction, DeviceCommand, DeviceView } from "./device-kinds";

export interface QuickPress {
    readonly device: DeviceView;
    readonly action: DeviceAction;
    readonly command?: DeviceCommand;
}

export interface Selection {
    readonly presses: readonly QuickPress[];
    /** Whether a plain tap adds and removes, as after a long press. */
    readonly tapping: boolean;
}

export type SelectionEvent =
    | { readonly type: "toggle"; readonly press: QuickPress; readonly held: boolean }
    | { readonly type: "clear" };

export const EMPTY_SELECTION: Selection = { presses: [], tapping: false };

/** What a press changes: one device holds one press for each, so picking "off"
 *  after "on" replaces it rather than asking for both. */
export function pressSlot({ device, action, command }: QuickPress): string {
    const setting = command && "setting" in command ? String(command.setting) : "";
    const what =
        action === "turn-on" || action === "turn-off"
            ? "power"
            : action === "lock" || action === "unlock" || action === "unlatch"
              ? "lock"
              : `${action}:${setting}`;
    return `${device.id}:${what}`;
}

function samePress(left: QuickPress, right: QuickPress): boolean {
    return (
        left.action === right.action &&
        JSON.stringify(left.command ?? null) === JSON.stringify(right.command ?? null)
    );
}

export function selectionReducer(state: Selection, event: SelectionEvent): Selection {
    if (event.type === "clear") return EMPTY_SELECTION;
    const slot = pressSlot(event.press);
    const found = state.presses.find((press) => pressSlot(press) === slot);
    const presses =
        found && samePress(found, event.press)
            ? state.presses.filter((press) => press !== found)
            : found
              ? state.presses.map((press) => (press === found ? event.press : press))
              : [...state.presses, event.press];
    if (presses.length === 0) return EMPTY_SELECTION;
    return { presses, tapping: state.tapping || event.held };
}

export interface QuickResult {
    readonly press: QuickPress;
    /** Why it failed; absent when it did not. */
    readonly error?: string;
}

/** All of them at once; one refusal stops none of the others. */
export async function runPresses(
    presses: readonly QuickPress[],
    run: (press: QuickPress) => Promise<void>
): Promise<QuickResult[]> {
    const settled = await Promise.allSettled(presses.map(run));
    return settled.map((outcome, index) => ({
        press: presses[index]!,
        ...(outcome.status === "rejected"
            ? {
                  error:
                      outcome.reason instanceof Error
                          ? outcome.reason.message
                          : String(outcome.reason)
              }
            : {})
    }));
}
