/**
 * The summaries prompt compression writes (`compress.ts`), and the turns
 * that ask for them: the compatible API and Polar's chat. Server-only.
 *
 * A summary is written by the model the call is already routed to, so no
 * part of the conversation reaches a provider the call would not have
 * reached anyway. The same stale middle is asked about again on every turn
 * of a long conversation, so a summary is remembered per person by the
 * digest of what it summarized: a conversation pays for each summary once,
 * not once a turn.
 */

import { createHash } from "node:crypto";
import { generateText, type ModelMessage } from "ai";
import { answeredBy, type ResolvedModel } from "@/lib/polar/models";
import { answerUsage, recordPolarUsage, routeRecord, type PolarUsageSurface } from "@/lib/polar/usage";
import { compressMessages, type CompressResult, type Summarize } from "@/lib/polar/quality/compress";
import { qualitySettings } from "@/lib/polar/quality/settings";

/** Longest summary a compression asks for, in tokens. */
const SUMMARY_TOKENS = 2_000;
/** Summaries remembered in this process. */
const REMEMBERED_MOST = 500;

const remembered = new Map<string, string>();

function remember(key: string, summary: string): void {
    if (remembered.size >= REMEMBERED_MOST) {
        const oldest = remembered.keys().next().value;
        if (oldest !== undefined) remembered.delete(oldest);
    }
    remembered.set(key, summary);
}

/** Forgets every remembered summary (tests). */
export function forgetSummaries(): void {
    remembered.clear();
}

/** The summarizer for one call: its routed model, its usage recorded. */
export function summarizerFor(
    userId: string,
    resolved: ResolvedModel,
    signal: AbortSignal | undefined,
    surface: PolarUsageSurface
): Summarize {
    return async ({ system, prompt }) => {
        const key = `${userId}\u0000${createHash("sha256").update(system).update("\u0000").update(prompt).digest("hex")}`;
        const known = remembered.get(key);
        if (known !== undefined) return known;
        const result = await generateText({
            model: resolved.model,
            system,
            prompt,
            maxOutputTokens: SUMMARY_TOKENS,
            maxRetries: 0,
            abortSignal: signal
        });
        const answered = answeredBy(resolved);
        void recordPolarUsage({
            userId,
            threadId: null,
            messageId: null,
            provider: answered.option.provider,
            model: answered.option.model,
            payer: answered.credential.source,
            usage: answerUsage(result.totalUsage, answered.option),
            ...routeRecord(resolved),
            surface
        }).catch((error: unknown) => {
            console.error("polar: compression usage not recorded", error instanceof Error ? error.message : error);
        });
        if (result.text.trim()) remember(key, result.text);
        return result.text;
    };
}

/**
 * A chat turn's messages compressed in the mode the person chose for chat
 * (off unless they turned it on). Never fails the turn: anything that goes
 * wrong sends the messages as they were.
 */
export async function compressForChat(
    userId: string,
    messages: ModelMessage[],
    resolved: ResolvedModel,
    signal?: AbortSignal
): Promise<ModelMessage[]> {
    try {
        const { compressChat } = await qualitySettings(userId);
        if (compressChat === "off") return messages;
        const result: CompressResult = await compressMessages(
            messages,
            compressChat,
            compressChat === "lossless" ? undefined : summarizerFor(userId, resolved, signal, "helper")
        );
        return result.messages;
    } catch (error) {
        console.warn("polar: chat compression skipped", error instanceof Error ? error.message : error);
        return messages;
    }
}
