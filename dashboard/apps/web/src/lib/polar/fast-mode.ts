/**
 * The faster, dearer tier a running Claude Code or Codex session can be
 * switched to.
 * Only where Anthropic documents it for the model the session is on: turning it
 * on elsewhere would move the session to another model, or be refused. Pure.
 *
 * https://code.claude.com/docs/en/fast-mode
 *
 * Codex says itself which models have one (`model/list`, `serviceTiers`), and
 * takes it turn by turn in Chat only. Asked for on a model without it, Codex
 * answers at the standard speed.
 */

import { isClaudePlanProvider } from "@/lib/polar/chatgpt-plan/accounts";

/** Fable 5.2, Opus 5.5 and Opus 5, by their alias, dated or long-context id. */
const FAST_MODELS = /^claude-(fable-5-2|opus-5-5|opus-5)(-\d{8})?(\[1m\])?$/;

export function offersFastMode(session: {
    readonly cli: string;
    readonly place: string;
    readonly provider: string | null | undefined;
    readonly model: string | null | undefined;
    readonly surface?: string;
    /** Whether the tool listed the faster tier for the model; absent is not known. */
    readonly listed?: boolean;
}): boolean {
    if (session.cli === "codex")
        return (
            session.place !== "computer" &&
            session.surface === "chat" &&
            session.listed !== false
        );
    if (session.cli !== "claude" || session.place === "computer") return false;
    const provider = session.provider ?? "";
    // Anthropic itself: other providers say fast mode is not available on them.
    if (provider !== "anthropic" && !isClaudePlanProvider(provider)) return false;
    return FAST_MODELS.test(session.model ?? "");
}
