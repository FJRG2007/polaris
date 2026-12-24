/**
 * The light tier: a short question that reads like one a widget answers but
 * that `detect.ts` could not take apart ("is it going to be windy in Lisbon on
 * Sunday?"). The quickest model this person can use is asked, with a prompt
 * of a few lines and one tool, `show_widget`, only to say which widget and with
 * what - never to answer. No tool catalog, no web, no conversation. What it
 * names is then answered by `run.ts` exactly as a detected question is.
 *
 * A model that names nothing, or anything the fast path cannot answer, leaves
 * the question to the full turn; what it spent is recorded either way.
 *
 * Server-only.
 */

import { z } from "zod";
import { generateText, tool } from "ai";
import { PLAIN_TURN } from "@/lib/polar/automatic";
import { polarInputSchema } from "@/lib/polar/tool-input";
import { automaticChoice } from "@/lib/polar/shared";
import { answeredBy, resolvePolarModel } from "@/lib/polar/models";
import { answerUsage, recordPolarUsage, routeRecord } from "@/lib/polar/usage";
import { languageCode, type DetectedIntent } from "@/lib/polar/intents/detect";
import { helperMaySpend, helperReasoning, type PolarHelper } from "@/lib/polar/helper-model";
import { answerIntent, detectWithRates, type IntentAnswer, type IntentContext } from "@/lib/polar/intents/run";

export const SHOW_WIDGET_TOOL = "show_widget";

export const showWidgetSchema = z.object({
    w: z.enum(["translate", "weather", "calc", "none"]),
    /** translate: the text; calc: the expression as the calculator reads it. */
    q: z.string().max(1_500).optional(),
    /** translate: the target language, in English. */
    to: z.string().max(40).optional(),
    /** weather: the place. */
    place: z.string().max(120).optional()
});
export type ShowWidget = z.infer<typeof showWidgetSchema>;

const SYSTEM = [
    "Pick the widget that answers the question, or none. Never answer it yourself.",
    'calc q is an expression such as "1.5 lb in oz", "100 usd in eur", "time in tokyo", "days until 25 dec", "15% of 80".',
    "weather needs place. translate needs q and to (a language name in English)."
].join(" ");

/** The detector's intent for what the model named, or null. Pure. */
export async function intentOfWidget(widget: ShowWidget, context: IntentContext): Promise<DetectedIntent | null> {
    if (widget.w === "translate" && widget.q?.trim()) {
        const to = widget.to ? languageCode(widget.to) : null;
        if (widget.to && !to) return null;
        return { kind: "translate", text: widget.q.trim(), to };
    }
    if (widget.w === "weather" && widget.place?.trim()) return { kind: "weather", place: widget.place.trim() };
    if (widget.w === "calc" && widget.q?.trim()) {
        const found = await detectWithRates(widget.q.trim(), context);
        return found && "intent" in found && found.intent.kind === "calc" ? found.intent : null;
    }
    return null;
}

/** Asks the quick model which widget answers `question`; null leaves it to the turn. */
export async function lightAnswer(
    question: string,
    context: IntentContext,
    threadId: string
): Promise<IntentAnswer | null> {
    const resolved = await resolvePolarModel(context.userId, automaticChoice("fast"), PLAIN_TURN).catch(() => null);
    if (!resolved || typeof resolved === "string") return null;
    const helper: PolarHelper = { resolved, source: "automatic" };
    if (!(await helperMaySpend(context.userId, helper))) return null;
    let picked: ShowWidget | null = null;
    try {
        const answer = await generateText({
            maxRetries: 0,
            model: resolved.model,
            system: SYSTEM,
            prompt: question,
            tools: {
                [SHOW_WIDGET_TOOL]: tool({ description: "Show a widget.", inputSchema: polarInputSchema(showWidgetSchema) })
            },
            toolChoice: "required",
            maxOutputTokens: 120,
            reasoning: helperReasoning(helper),
            abortSignal: AbortSignal.timeout(15_000)
        });
        const answered = answeredBy(resolved);
        await recordPolarUsage({
            userId: context.userId,
            threadId,
            messageId: null,
            provider: answered.option.provider,
            model: answered.option.model,
            payer: answered.credential.source === "instance" ? "instance" : "own",
            usage: answerUsage(answer.totalUsage, answered.option),
            surface: "widget",
            ...routeRecord(resolved)
        }).catch((error: unknown) => console.error("polar: could not record the widget pick", error));
        const call = answer.toolCalls.find((entry) => entry.toolName === SHOW_WIDGET_TOOL);
        const parsed = showWidgetSchema.safeParse(call?.input);
        picked = parsed.success ? parsed.data : null;
    } catch (error) {
        console.warn("polar: the light tier could not pick a widget", error instanceof Error ? error.name : "");
        return null;
    }
    if (!picked || picked.w === "none") return null;
    const intent = await intentOfWidget(picked, context);
    return intent ? answerIntent(intent, context) : null;
}
