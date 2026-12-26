/**
 * Why Codex failed, as one of a few reasons a person can act on. What Codex
 * said is read to pick one and never shown: its messages name paths, hosts and
 * request ids. Pure.
 */

import { z } from "zod";
import { CodexConnectionClosed, CodexRpcError, CodexRpcTimeout } from "./rpc";

export type CodexFailure = "auth" | "usage" | "model" | "provider" | "connection" | "timeout" | "unreadable" | "unknown";

/** The sentence each reason puts on the session. The `auth` one is worded so
 *  `signin-refusal.ts` reads it as a refused sign-in. */
export const FAILURE_SENTENCES: Readonly<Record<CodexFailure, string>> = {
    auth: "Codex's authentication failed. Reconnect the account in Polar's providers, then send the message again.",
    usage: "This account reached its usage limit. Wait for it to reset or pick another account.",
    model: "Codex cannot use the selected model on this account. Pick another model and send the message again.",
    provider: "OpenAI could not answer. Send the message again in a moment.",
    connection: "The connection to Codex was lost. Send the message again to restart it.",
    timeout: "Codex stopped responding. Send the message again to restart it.",
    unreadable: "Codex answered in a way Polaris could not read. Send the message again.",
    unknown: "The agent stopped before it answered."
};

/** In order: the first that matches wins. Codex's `codexErrorInfo` names are
 *  matched along with its words. */
const WORDS: readonly (readonly [CodexFailure, RegExp])[] = [
    ["auth", /unauthorized|\b401\b|authentication|not logged in|refresh token|token (is |has )?expired/i],
    ["usage", /usage ?limit|rate.?limit|quota|\b429\b/i],
    ["model", /(unknown|invalid|unsupported) model|model\b.{0,80}(not (found|supported|available)|does not exist)/i],
    ["connection", /connection ?(failed|refused|reset|closed)|stream ?(disconnected|connection)|network|dns error/i],
    ["provider", /overloaded|internal ?server ?error|bad gateway|service unavailable|\b50[0-4]\b/i]
];

/** The reason behind `error`: a failed request, or a failed turn's text. */
export function codexFailureOf(error: unknown): CodexFailure {
    if (error instanceof CodexRpcTimeout) return "timeout";
    if (error instanceof CodexConnectionClosed) return "connection";
    if (error instanceof z.ZodError) return "unreadable";
    const text =
        typeof error === "string"
            ? error
            : error instanceof CodexRpcError
              ? `${error.message} ${JSON.stringify(error.data ?? "")}`
              : "";
    return WORDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "unknown";
}

/** Whether `thread/resume` failed because Codex holds no such thread
 *  (app-server: `no rollout found for thread id <id>`, `thread not found`,
 *  `invalid thread id`, all as an invalid request). */
export function isMissingThread(error: unknown): boolean {
    return (
        error instanceof CodexRpcError &&
        error.code === -32600 &&
        /no rollout found|thread not found|invalid thread id/i.test(error.message)
    );
}
