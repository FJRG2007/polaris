/**
 * Editing the list of actions one control runs (a button, what holding it runs,
 * a knob press): pure functions from the stored value to the next, so the
 * editor, a drop onto a control and the tests all change a list the same way.
 * The stored value is the core's (`actionStepsValue`): nothing, the one
 * action's id, or the list.
 */

import {
    actionStepsOf,
    actionStepsValue,
    PLUGIN_ACTION_DELAY_MAX_MS,
    PLUGIN_ACTION_STEPS_MAX,
    type PluginActionStep,
    type PluginSettingValue
} from "@polaris/core/device-plugins";

/** The longest list a control holds. */
export const MAX_STEPS = PLUGIN_ACTION_STEPS_MAX;
/** The longest wait before a step, in milliseconds. */
export const MAX_WAIT_MS = PLUGIN_ACTION_DELAY_MAX_MS;

/** The value to store for these steps: the first one has nothing to wait for. */
function store(steps: readonly PluginActionStep[]): PluginSettingValue {
    return actionStepsValue(
        steps.map((step, index) =>
            index === 0 && step.delay !== undefined ? { action: step.action } : step
        )
    );
}

/** A wait as stored: whole milliseconds within the limit, none when it is zero. */
export function clampWait(ms: number): number {
    return Number.isFinite(ms) ? Math.min(Math.max(Math.round(ms), 0), MAX_WAIT_MS) : 0;
}

/**
 * What a control's list may hold: never an action that lasts while the
 * control is held (push to talk, hold to mute), which is a control's only
 * action since nothing in a list lets it go.
 */
export interface StepRules {
    readonly held: ReadonlySet<string>;
}

/** No action lasts while held: the rules when nothing says otherwise. */
export const OPEN_STEP_RULES: StepRules = { held: new Set() };

/** Why nothing more can be added after what `value` holds: null when something can. */
export function appendBlock(value: PluginSettingValue, rules: StepRules): "full" | "held" | null {
    const steps = actionStepsOf(value);
    if (steps.length >= MAX_STEPS) return "full";
    return steps.some((step) => rules.held.has(step.action)) ? "held" : null;
}

/** Whether `action` can be one of several steps. */
export function listable(action: string, rules: StepRules): boolean {
    return !rules.held.has(action);
}

/** The list with `action` after the others, or null when it cannot join them (`appendBlock`, `listable`). */
export function appendStep(
    value: PluginSettingValue,
    action: string,
    rules: StepRules = OPEN_STEP_RULES
): PluginSettingValue | null {
    const steps = actionStepsOf(value);
    if (steps.length === 0) return store([{ action }]);
    if (appendBlock(value, rules) !== null || !listable(action, rules)) return null;
    return store([...steps, { action }]);
}

/** The list without the step at `index`. */
export function removeStep(value: PluginSettingValue, index: number): PluginSettingValue {
    return store(actionStepsOf(value).filter((_, at) => at !== index));
}

/** The list with the step at `from` moved to `to`; a move that changes nothing answers the value as it was. */
export function moveStep(value: PluginSettingValue, from: number, to: number): PluginSettingValue {
    const steps = [...actionStepsOf(value)];
    if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length)
        return value;
    const [moved] = steps.splice(from, 1);
    steps.splice(to, 0, moved!);
    return store(steps);
}

/** The list with the step at `index` running another action, keeping its wait. */
export function setStepAction(
    value: PluginSettingValue,
    index: number,
    action: string
): PluginSettingValue {
    return store(
        actionStepsOf(value).map((step, at) => (at === index ? { ...step, action } : step))
    );
}

/** The list with the wait before the step at `index` set to `ms`; zero takes it away. */
export function setStepWait(
    value: PluginSettingValue,
    index: number,
    ms: number
): PluginSettingValue {
    const wait = clampWait(ms);
    return store(
        actionStepsOf(value).map((step, at) =>
            at === index
                ? wait > 0
                    ? { action: step.action, delay: wait }
                    : { action: step.action }
                : step
        )
    );
}
