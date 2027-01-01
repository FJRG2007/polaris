/**
 * The names of Polar's computer tools and how a step of them reads, for the
 * chat's step lines and approval cards. Pure and client-safe: the tools are in
 * `computer-tools.ts`, which is server-only.
 */

import type { ComputerScene } from "@polaris/core";
import { isEditor, isRiskyWords, isSearchField } from "@polaris/core/computer-words";

export const COMPUTER_TOOLS = {
    apps: "computer_list_apps",
    look: "computer_look",
    act: "computer_act",
    open: "computer_open_app",
    point: "computer_point"
} as const;

export function isComputerTool(name: string): boolean {
    return (Object.values(COMPUTER_TOOLS) as string[]).includes(name);
}

/** Whether the newest answer has used the computer. */
export function usingComputer(messages: readonly { role: string; parts: readonly { type: string; toolName?: string }[] }[]): boolean {
    const last = messages.at(-1);
    return last?.role === "assistant" && last.parts.some((part) => isComputerTool(part.toolName ?? part.type.replace(/^tool-/, "")));
}

export type ComputerStepKind =
    | "apps"
    | "look"
    | "click"
    | "drag"
    | "scroll"
    | "type"
    | "keys"
    | "wait"
    | "open"
    | "point";

export interface ComputerStep {
    readonly kind: ComputerStepKind;
    /** What it acts on, as the model named it; "" when it did not. */
    readonly target: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, 80) : "");

export function computerStepOf(name: string, input: unknown): ComputerStep | null {
    if (!isComputerTool(name)) return null;
    const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    if (name === COMPUTER_TOOLS.apps) return { kind: "apps", target: "" };
    if (name === COMPUTER_TOOLS.look) return { kind: "look", target: text(fields.app) };
    if (name === COMPUTER_TOOLS.open) return { kind: "open", target: text(fields.app) };
    if (name === COMPUTER_TOOLS.point) return { kind: "point", target: "" };
    const action = text(fields.action);
    const kind: ComputerStepKind =
        action === "drag" || action === "scroll" || action === "type" || action === "keys" || action === "wait"
            ? action
            : "click";
    return { kind, target: text(fields.target) || (kind === "keys" ? text(fields.keys) : "") };
}

type SceneElement = ComputerScene["elements"][number];

/** The smallest element of the last look under a point of its screenshot. */
export function elementAt(scene: ComputerScene | null, x: number, y: number): SceneElement | null {
    let found: SceneElement | null = null;
    for (const element of scene?.elements ?? []) {
        const [left, top, width, height] = element.box;
        if (x < left || y < top || x >= left + width || y >= top + height) continue;
        if (!found || width * height < found.box[2] * found.box[3]) found = element;
    }
    return found;
}

/** The element a step names, by its id or by its point. */
export function stepElement(scene: ComputerScene | null, id: unknown, x: unknown, y: unknown): SceneElement | null {
    if (typeof id === "string") return scene?.elements.find((element) => element.id === id) ?? null;
    return typeof x === "number" && typeof y === "number" ? elementAt(scene, x, y) : null;
}

/** Without a name, clicking these only moves the caret or the view. */
const HARMLESS_UNNAMED: ReadonlySet<string> = new Set(["edit", "document", "combobox", "scrollbar"]);

/**
 * A click asks when the model or the window says it buys, sends, deletes or
 * accepts, and when the look lists nothing named under it: the model's own words
 * alone never clear a click.
 */
function clickNeedsCard(element: SceneElement | null, target: string): boolean {
    if (isRiskyWords(target) || !element) return true;
    if (element.name) return isRiskyWords(element.name);
    return !HARMLESS_UNNAMED.has(element.role);
}

/**
 * Whether one action asks first, judged on the last look. Enter, typed or
 * pressed, sends in most chat and mail apps: it is free only in a search or
 * address field, and in a document where it is a new line (there, with Ctrl it
 * still sends, so that asks).
 */
export function computerHighRisk(input: unknown, scene: ComputerScene | null): boolean {
    const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const action = text(fields.action);
    const target = text(fields.target);
    if (action === "wait" || action === "scroll") return false;
    const element = stepElement(scene, fields.element, fields.x, fields.y);
    if (action === "drag") {
        const end = stepElement(scene, undefined, fields.toX, fields.toY);
        return clickNeedsCard(element, target) || (end !== null && isRiskyWords(end.name));
    }
    if (action !== "type" && action !== "keys") return clickNeedsCard(element, target);
    const pointed = fields.element !== undefined || fields.x !== undefined;
    // Typing at an element clicks it first.
    if (pointed && !(element && HARMLESS_UNNAMED.has(element.role)) && clickNeedsCard(element, target)) return true;
    const focus = pointed ? element : (scene?.focus ?? null);
    let enter = false;
    let modified = false;
    if (action === "type") enter = typeof fields.text === "string" && /[\r\n]/.test(fields.text);
    else {
        const chord = (typeof fields.keys === "string" ? fields.keys : "").toLowerCase().split("+").map((part) => part.trim());
        const key = chord.at(-1);
        if (key === "delete" || key === "del") return true;
        enter = key === "enter" || key === "return";
        modified = chord.some((part) => part === "ctrl" || part === "control");
        // Space presses the button that has the keyboard.
        if (key === "space" && focus && !["edit", "document", "combobox"].includes(focus.role))
            return !focus.name || isRiskyWords(`${focus.name} ${target}`);
    }
    if (!enter) return false;
    if (isRiskyWords(target) || !focus) return true;
    return !(isSearchField(focus) || (!modified && isEditor(focus)));
}
