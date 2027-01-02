/**
 * One account's plan usage as every screen reads it, whatever provider it came
 * from, and the pure rules drawing it needs.
 *
 * Client-safe.
 */

export const PLAN_PROVIDERS = [
    "claude",
    "codex",
    "opencode-go",
    "copilot",
    "deepseek",
    "mistral",
    "glm",
    "kimi",
    "minimax"
] as const;
export type PlanProvider = (typeof PLAN_PROVIDERS)[number];

export type PlanWindowKind = "session" | "weekly" | "model-weekly" | "monthly";

export interface PlanWindow {
    readonly kind: PlanWindowKind;
    /** The model or allowance a window is about ("Fable", "chat"); null for the plan's own. */
    readonly label: string | null;
    /** 0-100, or null when the provider named the window and not how full it is. */
    readonly usedPercent: number | null;
    /** Epoch ms, or null when the provider named none. */
    readonly resetsAt: number | null;
}

/** Money spent beyond the plan, in the currency's major unit. */
export interface PlanSpend {
    readonly used: number | null;
    readonly limit: number | null;
    readonly currency: string;
    readonly enabled: boolean;
}

/** What is left to spend: money, or a provider's own credits (null currency). */
export interface PlanBalance {
    readonly currency: string | null;
    readonly amount: number;
    readonly granted: number | null;
    readonly toppedUp: number | null;
    readonly unlimited: boolean;
}

export interface PlanResetCredits {
    readonly available: number;
    readonly nextExpiresAt: number | null;
    readonly expiries: readonly number[];
}

/**
 * - ok: the last read answered.
 * - no-access: this sign-in is not allowed to read usage.
 * - signed-out: the provider refused the sign-in.
 * - rate-limited / error: the last read failed; older figures stay.
 * - pending: nothing read yet.
 */
export type PlanStatus = "ok" | "no-access" | "signed-out" | "rate-limited" | "error" | "pending";

export interface PlanReading {
    readonly status: PlanStatus;
    readonly windows: readonly PlanWindow[];
    readonly spend: PlanSpend | null;
    readonly balances: readonly PlanBalance[];
    readonly resetCredits: PlanResetCredits | null;
    readonly plan: string | null;
    /** A notice the provider sent with its answer. */
    readonly notice: string | null;
    /** When the figures were true, epoch ms; null when there are none. */
    readonly readAt: number | null;
}

/** How full each window was at one moment: window key -> percent. */
export interface PlanSample {
    readonly at: number;
    readonly used: Readonly<Record<string, number>>;
}

export interface PlanAccountUsage {
    readonly id: string;
    readonly provider: PlanProvider;
    readonly name: string;
    readonly reading: PlanReading;
    readonly history: readonly PlanSample[];
}

export const EMPTY_READING: PlanReading = {
    status: "pending",
    windows: [],
    spend: null,
    balances: [],
    resetCredits: null,
    plan: null,
    notice: null,
    readAt: null
};

/** After this a reading is marked as old on screen. */
export const STALE_AFTER_MS = 30 * 60_000;

export const PLAN_PROVIDER_NAMES: Readonly<Record<PlanProvider, string>> = {
    claude: "Claude", // i18n-ignore: product name
    codex: "ChatGPT", // i18n-ignore: product name
    "opencode-go": "OpenCode Go", // i18n-ignore: product name
    copilot: "GitHub Copilot", // i18n-ignore: product name
    deepseek: "DeepSeek", // i18n-ignore: product name
    mistral: "Mistral", // i18n-ignore: product name
    glm: "GLM Coding Plan", // i18n-ignore: product name
    kimi: "Kimi Code", // i18n-ignore: product name
    minimax: "MiniMax" // i18n-ignore: product name
};

/** The logo slug of each provider. */
export const PLAN_PROVIDER_LOGOS: Readonly<Record<PlanProvider, string>> = {
    claude: "anthropic",
    codex: "openai",
    "opencode-go": "opencode",
    copilot: "github-copilot",
    deepseek: "deepseek",
    mistral: "mistral",
    glm: "zai-coding-plan",
    kimi: "kimi-code-plan-global",
    minimax: "minimax"
};

/** The label of a window that counts tool calls and not the models' own use. */
export const TOOLS_LABEL = "MCP";

export const windowKey = (window: Pick<PlanWindow, "kind" | "label">): string =>
    window.label ? `${window.kind}:${window.label}` : window.kind;

/** A window whose reset has passed holds nothing any more. Pure. */
export function liveWindow(window: PlanWindow, now: number): PlanWindow {
    return window.resetsAt !== null && window.resetsAt <= now
        ? { ...window, usedPercent: 0, resetsAt: null }
        : window;
}

export type PlanTone = "success" | "warning" | "danger";

/** Green under 80, yellow from 80, red when used up, on the rounded figure. Pure. */
export function toneOf(usedPercent: number): PlanTone {
    const used = Math.round(usedPercent);
    if (used >= 100) return "danger";
    return used >= 80 ? "warning" : "success";
}

export type PlanShows = "used" | "left";

export function shownPercent(usedPercent: number, shows: PlanShows): number {
    const used = Math.min(100, Math.max(0, Math.round(usedPercent)));
    return shows === "left" ? 100 - used : used;
}

export interface Countdown {
    readonly days: number;
    readonly hours: number;
    readonly minutes: number;
}

/** Time left, rounded up to the minute. Pure. */
export function countdown(until: number, now: number): Countdown {
    const total = Math.max(0, Math.ceil((until - now) / 60_000));
    return {
        days: Math.floor(total / 1440),
        hours: Math.floor((total % 1440) / 60),
        minutes: total % 60
    };
}

/** The window that binds first: the fullest of those with a figure. Pure. */
export function tightestWindow(windows: readonly PlanWindow[], now: number): PlanWindow | null {
    let found: PlanWindow | null = null;
    for (const raw of windows) {
        const window = liveWindow(raw, now);
        // A single model's allowance, or the tools', does not stop the others.
        if (
            window.kind === "model-weekly" ||
            window.label === TOOLS_LABEL ||
            window.usedPercent === null
        )
            continue;
        if (!found || window.usedPercent > (found.usedPercent ?? 0)) found = window;
    }
    return found;
}
