"use strict";

// What a button, a hold or a knob press runs: an ordered list of steps, each an
// action with an optional wait before it. A file from before lists holds one
// action as plain text, which reads as a list of one.

const MAX_STEPS = 8;
const MAX_DELAY_MS = 10_000;
/** The settings that hold a control's steps: a button, what holding it runs, a knob press; on any page. */
const CONTROL_KEY = /^(button|press|hold)([1-4])(@\d+)?$/;
/** What the controller is told a multi-step control runs: one id per control, so a press says which list it is. */
const STACK_PREFIX = "custom:stack.";
/** The device's own actions, which the controller runs (`runAction`) rather than the app. */
const DEVICE_PREFIX = "device:";
/** Actions that last while the control is held and end when it is let go: never one step of a list. */
const HELD_ACTION = /^device:(hold[1-4]|discord\.ptt)$/;

/** Whether `action` lasts while its control is held, so a list, which nothing lets go, cannot run it. */
function isHeld(action) {
    return HELD_ACTION.test(action);
}

/** A control's steps, in order: the plain-text action as one, a list as it is (a damaged entry dropped), else none. */
function readSteps(value) {
    if (typeof value === "string") return value.length > 0 && value.length <= 64 ? [{ action: value }] : [];
    if (!Array.isArray(value)) return [];
    const steps = [];
    for (const item of value.slice(0, MAX_STEPS)) {
        if (!item || typeof item !== "object" || typeof item.action !== "string") continue;
        if (item.action.length === 0 || item.action.length > 64) continue;
        const delay = Number.isInteger(item.delay) && item.delay > 0 ? Math.min(item.delay, MAX_DELAY_MS) : 0;
        steps.push(delay > 0 ? { action: item.action, delay } : { action: item.action });
    }
    return steps;
}

/** Every action any control holds, in any step, for what needs to know whether one kind is in use. */
function heldActions(values) {
    const held = [];
    for (const [key, value] of Object.entries(values ?? {})) {
        if (CONTROL_KEY.test(key)) for (const step of readSteps(value)) held.push(step.action);
    }
    return held;
}

/** The id the controller reports for a control that runs several steps. */
function stackIdOf(key) {
    return `${STACK_PREFIX}${key}`;
}

/** The setting a stack id belongs to, or null when the id is not one. */
function stackKeyOf(id) {
    if (typeof id !== "string" || !id.startsWith(STACK_PREFIX)) return null;
    const key = id.slice(STACK_PREFIX.length);
    return CONTROL_KEY.test(key) ? key : null;
}

/** Whether a control's steps cannot be told to the controller as the one action it understands. */
function isStack(steps) {
    return steps.length > 1 || (steps.length === 1 && steps[0].delay !== undefined);
}

/**
 * The values as the native module reads them, which know one action per
 * control: a single step is that action, nothing is nothing, and several are
 * one id for the whole list (the controller draws it as an app action).
 */
function nativeValues(values) {
    const out = { ...values };
    for (const [key, value] of Object.entries(values ?? {})) {
        if (!CONTROL_KEY.test(key) || typeof value === "string" || value === null) continue;
        const steps = readSteps(value);
        out[key] = steps.length === 0 ? null : isStack(steps) ? stackIdOf(key) : steps[0].action;
    }
    return out;
}

/**
 * What the controller names each multi-step control on its screen: the first
 * action's name and how many more follow, or just the count when that action
 * has no name the app gave. `named` maps an action id to the app's name for it.
 */
function stackNames(values, named, locale) {
    const spanish = /^es\b/i.test(locale ?? "");
    const names = {};
    for (const [key, value] of Object.entries(values ?? {})) {
        if (!CONTROL_KEY.test(key)) continue;
        const steps = readSteps(value);
        if (!isStack(steps)) continue;
        const first = named?.[steps[0].action];
        const more = steps.length - 1;
        names[stackIdOf(key)] = first && more > 0 ? `${first} +${more}` : first ?? `${steps.length} ${spanish ? "acciones" : "actions"}`;
    }
    return names;
}

/** A control's name in a sentence, in the page's language. */
function controlName(key, locale) {
    const match = CONTROL_KEY.exec(key);
    if (!match) return key;
    const spanish = /^es\b/i.test(locale ?? "");
    const slot = match[2];
    if (match[1] === "button") return spanish ? `Botón ${slot}` : `Button ${slot}`;
    if (match[1] === "hold") return spanish ? `Mantener botón ${slot}` : `Hold button ${slot}`;
    return spanish ? `Pulsar rueda ${slot}` : `Press knob ${slot}`;
}

/**
 * Runs `steps` in order, waiting out each step's delay and each action before
 * the next. `run(action)` answers true when it went through; false or a throw
 * is a failure. A failed step does not stop the ones after it (the same choice
 * as a macro of the app's: pressing mute in Discord and in Polaris must still
 * mute Polaris when Discord is closed), and `failed(step, index)` hears each so
 * it can be shown. The answer is how many failed.
 */
async function runSteps(steps, run, sleep, failed) {
    let failures = 0;
    for (const [index, step] of steps.entries()) {
        if (step.delay > 0) await sleep(step.delay);
        let ok = false;
        try {
            ok = (await run(step.action)) === true;
        } catch {
            ok = false;
        }
        if (ok) continue;
        failures += 1;
        try {
            failed?.(step, index);
        } catch {
            // Telling about a failure never stops the steps after it.
        }
    }
    return failures;
}

/** The line shown on the page after steps failed, or null for none. */
function failureNote(key, failed, total, locale) {
    if (failed === 0) return null;
    const spanish = /^es\b/i.test(locale ?? "");
    const name = controlName(key, locale);
    const all = failed >= total;
    let text;
    if (spanish) text = all ? (total === 1 ? `${name}: la acción no se ejecutó.` : `${name}: ninguna de las ${total} acciones se ejecutó.`) : `${name}: ${failed} de ${total} acciones no se ejecutaron. Las demás sí.`;
    else text = all ? (total === 1 ? `${name}: the action did not run.` : `${name}: none of the ${total} actions ran.`) : `${name}: ${failed} of ${total} actions did not run. The rest did.`;
    return { tone: "warn", text };
}

module.exports = { MAX_STEPS, MAX_DELAY_MS, CONTROL_KEY, STACK_PREFIX, DEVICE_PREFIX, isHeld, readSteps, heldActions, stackIdOf, stackKeyOf, isStack, nativeValues, stackNames, controlName, runSteps, failureNote };
