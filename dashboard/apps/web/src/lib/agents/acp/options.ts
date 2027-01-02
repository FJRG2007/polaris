/**
 * The options an agent offers with its conversation (ACP's `configOptions`),
 * read for the three things a session is set to: its model, how hard it
 * thinks, and its faster tier. Pure.
 */

import type * as core from "@polaris/core";
import type * as acp from "@agentclientprotocol/sdk";

/** What a session is set to, as its Chat has to have it. */
export interface ChatSettings {
    /** Null is the agent's own default. */
    readonly model: string | null;
    readonly effort: string | null;
    readonly fast: boolean;
    /** Null leaves the agent in the mode it starts in. */
    readonly mode: core.SessionPermissionMode | null;
}

/** An agent just started, with nothing of the session's applied. */
export const NO_SETTINGS: ChatSettings = { model: null, effort: null, fast: false, mode: null };

/** The protocol's own categories; the faster tier has none, and is known by the
 *  id Claude Code's adapter gives it. */
const KINDS = {
    model: { category: "model", id: "model" },
    effort: { category: "thought_level", id: "effort" },
    fast: { category: null, id: "fast" }
} as const;

/** The option for one of them, or undefined when the agent has none. */
export function findOption(
    options: readonly acp.SessionConfigOption[],
    what: keyof typeof KINDS
): acp.SessionConfigOption | undefined {
    const kind = KINDS[what];
    return (
        options.find((option) => kind.category !== null && option.category === kind.category) ??
        options.find((option) => option.id === kind.id)
    );
}

/**
 * The value to send for `wanted`, or null when the option has none for it. A
 * model is matched by its id, with or without the provider in front of it:
 * agents that hold several providers file `gpt-5.6` under `openai/gpt-5.6`.
 */
export function optionValue(
    option: acp.SessionConfigOption,
    wanted: string | boolean
): string | boolean | null {
    if (option.type === "boolean") return typeof wanted === "boolean" ? wanted : null;
    const word = typeof wanted === "boolean" ? (wanted ? "on" : "off") : wanted;
    const entries: readonly (acp.SessionConfigSelectOption | acp.SessionConfigSelectGroup)[] =
        option.options;
    const values = entries.flatMap((entry) =>
        "options" in entry ? entry.options.map((each) => each.value) : [entry.value]
    );
    if (values.includes(word)) return word;
    const filed = values.filter((value) => value.endsWith(`/${word}`) || word.endsWith(`/${value}`));
    // Two providers with the same model: neither is the one that was picked.
    return filed.length === 1 ? filed[0]! : null;
}
