/**
 * A chat turn answered by a widget instead of a model (`detect.ts`, `run.ts`,
 * `light.ts`). The answer is streamed back as the same `polar_show` tool part
 * a model would have written - stored with the thread, drawn by the same
 * cards, read back to the model as context on the next turn - with no text and
 * no web search.
 *
 * What it cost is recorded per intent in the usage records: nothing for a
 * question read and answered here (model `intent:<kind>`), the light model's
 * tokens for one it had to read (surface `widget`), and the translation
 * model's when no translation key is stored (surface `translate`).
 *
 * Server-only.
 */

import {
    createUIMessageStream,
    createUIMessageStreamResponse,
    generateId,
    type UIMessage
} from "ai";
import { recordPolarUsage } from "@/lib/polar/usage";
import { lightAnswer } from "@/lib/polar/intents/light";
import { POLAR_ASK_TOOL } from "@/lib/polar/ask";
import { POLAR_FORM_TOOL } from "@/lib/polar/forms";
import { POLAR_VISUAL_TOOL } from "@/lib/polar/visuals";
import { detectIntent } from "@/lib/polar/intents/detect";
import { answerIntent, detectWithRates, type IntentAnswer, type IntentContext } from "@/lib/polar/intents/run";

/** The provider an answer made without a model is recorded under. */
export const INTENT_PROVIDER = "polaris";

/** The widget answer to `question`, or null to leave it to the model. */
export async function intentAnswerFor(
    question: string,
    context: IntentContext,
    threadId: string
): Promise<{ answer: IntentAnswer; tier: 1 | 2 } | null> {
    const found = await detectWithRates(question, context);
    if (!found) return null;
    if (found.tier === 2) {
        const answer = await lightAnswer(question, context, threadId);
        return answer ? { answer, tier: 2 } : null;
    }
    if (!("intent" in found)) return null;
    const answer = await answerIntent(found.intent, context);
    return answer ? { answer, tier: 1 } : null;
}

/** Whether a reply ended by asking the person something, so the next message
 *  is their answer to it rather than a question of their own. */
function endsAsking(message: UIMessage | undefined): boolean {
    if (!message || message.role !== "assistant") return false;
    const asks = new Set([`tool-${POLAR_ASK_TOOL}`, `tool-${POLAR_FORM_TOOL}`]);
    if (message.parts.some((part) => asks.has(part.type))) return true;
    const lastText = [...message.parts].reverse().find((part) => part.type === "text");
    return lastText?.type === "text" && /[?？]["'”’)\]]*\s*$/.test(lastText.text.trim());
}

/** Whether the newest message is a plain question a widget may answer: the
 *  person's, text only - a file, a form reply or an answer to what Polar just
 *  asked goes to the model. */
export function plainQuestion(messages: readonly UIMessage[]): string | null {
    const last = messages.at(-1);
    if (!last || last.role !== "user") return null;
    if (endsAsking(messages.at(-2))) return null;
    if (last.parts.some((part) => part.type !== "text" && !part.type.startsWith("data-"))) return null;
    const metadata = (last.metadata ?? {}) as Record<string, unknown>;
    if (metadata.form || metadata.goal) return null;
    const text = last.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("")
        .trim();
    return text || null;
}

/** The turn's response: the widget as a finished tool part, then the save. */
export function intentTurnResponse(input: {
    messages: UIMessage[];
    found: { answer: IntentAnswer; tier: 1 | 2 };
    userId: string;
    threadId: string;
    save: (finished: UIMessage[]) => Promise<void>;
}): Response {
    const { answer, tier } = input.found;
    const toolCallId = `intent-${generateId()}`;
    return createUIMessageStreamResponse({
        stream: createUIMessageStream({
            originalMessages: input.messages,
            generateId,
            execute: ({ writer }) => {
                writer.write({ type: "start", messageMetadata: { intent: answer.intent, tier } });
                writer.write({ type: "start-step" });
                writer.write({
                    type: "tool-input-available",
                    toolCallId,
                    toolName: POLAR_VISUAL_TOOL,
                    input: answer.visual
                });
                writer.write({
                    type: "tool-output-available",
                    toolCallId,
                    output: { ok: true, text: "Shown to the person." }
                });
                writer.write({ type: "finish-step" });
                writer.write({ type: "finish" });
            },
            onFinish: async ({ messages: finished, responseMessage }) => {
                await input.save(finished);
                if (tier !== 1) return;
                await recordPolarUsage({
                    userId: input.userId,
                    threadId: input.threadId,
                    messageId: responseMessage?.id ?? null,
                    provider: INTENT_PROVIDER,
                    model: `intent:${answer.intent}${answer.engine ? `:${answer.engine}` : ""}`,
                    payer: "own",
                    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
                    surface: "widget"
                }).catch((error: unknown) => console.error("polar: could not record the widget answer", error));
            }
        })
    });
}

/** Whether a question could be a widget's at all, read before anything is
 *  fetched for it: every other turn pays nothing for the fast path. */
export function mightBeWidget(question: string): boolean {
    return detectIntent(question, { locale: "en-US", timeZone: "UTC", now: Date.now() }) !== null;
}
