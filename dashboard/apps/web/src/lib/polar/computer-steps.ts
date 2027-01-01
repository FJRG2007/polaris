/**
 * The names of Polar's computer tools and how a step of them reads, for the
 * chat's step lines and approval cards. Pure and client-safe: the tools are in
 * `computer-tools.ts`, which is server-only.
 */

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

/** Words that mean money, sending, removing or agreeing, in the app's own language. */
const RISKY =
    /\b(buy|purchase|pay|order|checkout|subscribe|send|reply all|delete|remove|erase|discard|format|accept|agree|submit|confirm|publish|post|transfer|sign|install|uninstall|comprar|pagar|pedir|enviar|eliminar|borrar|quitar|descartar|aceptar|publicar|transferir|confirmar|firmar|instalar|desinstalar)\b/i;

/**
 * Whether one action buys, sends, deletes or accepts something, judged on what
 * the model says it is and on what the window calls it. A click on something
 * neither of them names is asked about too.
 */
export function computerHighRisk(input: unknown, elementName: string | null): boolean {
    const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const action = text(fields.action);
    if (action === "wait" || action === "scroll") return false;
    const words = `${text(fields.target)} ${elementName ?? ""}`.trim();
    if (action === "type") return false;
    if (action === "keys") {
        const keys = text(fields.keys).toLowerCase();
        if (/(^|\+)(delete|del)$/.test(keys)) return true;
        // Enter sends and confirms in most apps: asked when it is said to.
        return /(^|\+)(enter|return)$/.test(keys) && RISKY.test(words);
    }
    if (!words) return true;
    return RISKY.test(words);
}
