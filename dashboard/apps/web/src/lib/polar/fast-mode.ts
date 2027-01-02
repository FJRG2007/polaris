/**
 * The faster, dearer tier a running Claude Code session can be switched to.
 * Only where Anthropic documents it for the model the session is on: turning it
 * on elsewhere would move the session to another model, or be refused. Pure.
 *
 * https://code.claude.com/docs/en/fast-mode
 */

import { isClaudePlanProvider } from "@/lib/polar/chatgpt-plan/accounts";

/** Fable 5.2, Opus 5.5 and Opus 5, by their alias, dated or long-context id. */
const FAST_MODELS = /^claude-(fable-5-2|opus-5-5|opus-5)(-\d{8})?(\[1m\])?$/;

export function offersFastMode(session: {
    readonly cli: string;
    readonly place: string;
    readonly provider: string | null | undefined;
    readonly model: string | null | undefined;
}): boolean {
    if (session.cli !== "claude" || session.place === "computer") return false;
    const provider = session.provider ?? "";
    // Anthropic itself: other providers say fast mode is not available on them.
    if (provider !== "anthropic" && !isClaudePlanProvider(provider)) return false;
    return FAST_MODELS.test(session.model ?? "");
}
