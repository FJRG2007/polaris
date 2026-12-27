/**
 * The agent's answer as its hook carries it, for a tool Polaris reads no
 * transcript of. Stored beside what the transcript decoders store, so the
 * session view shows it the same way.
 */

import { createHash } from "node:crypto";
import { storeHistoryRows } from "@/lib/agents/session-history";
import { MAX_TEXT_CHARS, transcriptDecoder } from "@/lib/agents/transcript-decoders";

/** The answer a payload carries, or "" for none. `Stop` with
 *  `last_assistant_message` is Claude Code's shape (Qwen Code sends it, and
 *  Polaris's own plugins write it); `AgentResponse` with `text` is Cursor's
 *  `afterAgentResponse`. A subagent's end is another event and is left out. */
export function hookReply(payload: unknown): string {
    if (!payload || typeof payload !== "object") return "";
    const record = payload as Record<string, unknown>;
    const said =
        record.hook_event_name === "Stop"
            ? record.last_assistant_message
            : record.hook_event_name === "AgentResponse"
              ? record.text
              : "";
    if (typeof said !== "string") return "";
    const text = said.trim();
    return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS - 1)}\u2026` : text;
}

/** Keep that answer, once: a hook posted twice carries the same `seq`. Nothing
 *  for a tool whose transcript already gives its answers. */
export async function storeHookReply(
    session: { readonly id: string; readonly cli: string },
    payload: unknown,
    seq: bigint | null
): Promise<void> {
    const body = hookReply(payload);
    if (!body || transcriptDecoder(session.cli)) return;
    const key = seq ?? createHash("sha256").update(body).digest("hex").slice(0, 32);
    await storeHistoryRows(session.id, [
        { vendorId: `reply:${key}`, role: "agent", kind: "text", subject: "", ref: "", body, at: null }
    ]);
}
