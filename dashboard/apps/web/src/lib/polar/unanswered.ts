/**
 * Whether a finished answer said nothing. A turn can end on its tool steps -
 * the model stopped, or a provider ignored the last step's "answer now" - and
 * the screen would show the steps with nothing under them, which reads as an
 * answer that never came.
 *
 * And the other way round: a turn that did answer - text, a view it drew - and
 * then broke on a later call is not a turn that could not answer, so no
 * failure is written into it (`failureIntoAnswer`) or drawn under it
 * (`answered`).
 */

import type { UIMessageChunk } from "ai";
import {
    FAILURE_PART,
    decodeLocalFailure,
    decodeRuleFailure,
    decodePolarFailure,
    decodeSubscriptionFailure,
    type StoredFailure
} from "@/lib/polar/provider-failure";
import { POLAR_VISUAL_TOOL } from "@/lib/polar/visuals";
import { POLAR_IMAGE_TOOL, POLAR_VIDEO_TOOL } from "@/lib/polar/media/shared";
import { POLAR_ASK_TOOL } from "@/lib/polar/ask";
import { POLAR_FORM_TOOL } from "@/lib/polar/forms";
import { withoutPseudoToolCalls } from "@/lib/polar/pseudo-tools";

type AnswerPart = { type: string; text?: string; state?: string; toolName?: string };

/** True when nothing in the answer is for the person to read or act on. */
export function answeredNothing(parts: readonly AnswerPart[]): boolean {
    return !parts.some(
        (part) =>
            (part.type === "text" && !!withoutPseudoToolCalls(part.text ?? "").trim()) ||
            part.type === "file" ||
            part.type === FAILURE_PART ||
            part.type === `tool-${POLAR_VISUAL_TOOL}` ||
            part.type === `tool-${POLAR_ASK_TOOL}` ||
            part.type === `tool-${POLAR_FORM_TOOL}` ||
            part.type === `tool-${POLAR_IMAGE_TOOL}` ||
            part.type === `tool-${POLAR_VIDEO_TOOL}` ||
            (part.type === "dynamic-tool" && part.toolName === POLAR_VISUAL_TOOL) ||
            part.state === "approval-requested"
    );
}

/**
 * True while a streaming answer has nothing on screen yet: no words, no
 * reasoning, no step. The stream opens with the answering model's name long
 * before a slow model's first word, and that wait still reads as thinking. Pure.
 */
export function showsNothingYet(parts: readonly AnswerPart[]): boolean {
    return !parts.some(
        (part) =>
            (part.type === "text" && !!withoutPseudoToolCalls(part.text ?? "").trim()) ||
            (part.type === "reasoning" && !!part.text?.trim()) ||
            part.type === "file" ||
            part.type === FAILURE_PART ||
            part.type === "dynamic-tool" ||
            part.type.startsWith("tool-")
    );
}

/** True when the answer has something for the person besides a failure. Pure. */
export function answered(parts: readonly AnswerPart[]): boolean {
    return !answeredNothing(parts.filter((part) => part.type !== FAILURE_PART));
}

/**
 * Whether a failure stored in an answer is drawn. One that broke a turn which
 * had already answered is not; `no_answer` always is, since it is only written
 * when what the turn did say was no answer. Pure.
 */
export function showsFailure(failure: { code: string }, parts: readonly AnswerPart[]): boolean {
    return failure.code === "no_answer" || !answered(parts);
}

/** Why a turn that was asked twice still has nothing to show. */
export type NoAnswerReason = Extract<StoredFailure, { code: "no_answer" }>["reason"];

/** The reason a model's finish reason amounts to. Pure. */
export function noAnswerReason(finishReason: string | undefined): NoAnswerReason {
    if (finishReason === "length") return "length";
    if (finishReason === "content-filter") return "content";
    if (finishReason === "error") return "error";
    return "empty";
}

/** A card or a view the turn rightly ends on. */
function endsOnCard(parts: readonly AnswerPart[]): boolean {
    return parts.some(
        (part) =>
            part.state === "approval-requested" ||
            part.type === `tool-${POLAR_VISUAL_TOOL}` ||
            part.type === `tool-${POLAR_ASK_TOOL}` ||
            part.type === `tool-${POLAR_FORM_TOOL}`
    );
}

/**
 * A provider's refusal mid-answer is also written into the answer, just before
 * the stream's error, so the stored message says why it stopped - unless the
 * answer already has something to show, which a later refusal does not take
 * back.
 */
export function failureIntoAnswer(): TransformStream<UIMessageChunk, UIMessageChunk> {
    const parts: AnswerPart[] = [{ type: "text", text: "" }];
    return new TransformStream({
        transform(chunk, controller) {
            trackPart(parts, chunk);
            if (chunk.type === "error" && !answered(parts)) {
                const failure =
                    decodePolarFailure(chunk.errorText) ??
                    decodeSubscriptionFailure(chunk.errorText) ??
                    decodeLocalFailure(chunk.errorText) ??
                    decodeRuleFailure(chunk.errorText);
                controller.enqueue({
                    type: FAILURE_PART,
                    data: failure ?? { code: "no_answer", reason: "error" }
                });
            }
            controller.enqueue(chunk);
        }
    });
}

/** Adds what a chunk puts in the answer to `parts`, whose first entry holds the
 *  answer's text so far. */
function trackPart(parts: AnswerPart[], chunk: UIMessageChunk): void {
    if (chunk.type === "text-delta") parts[0]!.text += chunk.delta;
    else if (chunk.type === "tool-input-start" || chunk.type === "tool-input-available") {
        const type = chunk.dynamic ? "dynamic-tool" : `tool-${chunk.toolName}`;
        parts.push({ type, toolName: chunk.toolName });
    } else if (chunk.type === "tool-approval-request" && !chunk.isAutomatic) {
        // An automatic verdict is not a card: nothing waits on the person.
        parts.push({ type: "tool-approval", state: "approval-requested" });
    } else if (chunk.type === "file") parts.push({ type: "file" });
}

/**
 * The message the one step after an empty ending is asked with: the model
 * has what its tools returned and is told to answer from it.
 */
export const FINAL_ANSWER_NUDGE =
    "Answer the request above now, in plain words, from what your tool calls returned. Do not call any more tools.";

/**
 * A turn that ends on its tool steps with nothing for the person - or still
 * calling tools when it ran out of steps - gets one more step: `more` is asked
 * for it (a call with no tools), its chunks follow the answer's own, and the
 * answer's finish comes last - through `finished`, so what it says (the usage)
 * can count that step too. When that says nothing either, the answer is given
 * the reason (`reason`), so it never ends in silence. Nothing more is asked
 * after a failure or a stop.
 */
export function finalAnswer(
    more: () => Promise<ReadableStream<UIMessageChunk> | null>,
    finished?: (held: UIMessageChunk) => Promise<UIMessageChunk>,
    reason?: () => Promise<NoAnswerReason>
): TransformStream<UIMessageChunk, UIMessageChunk> {
    const parts: AnswerPart[] = [{ type: "text", text: "" }];
    let held: Extract<UIMessageChunk, { type: "finish" }> | null = null;
    let ended = false;
    const track = (chunk: UIMessageChunk, into: AnswerPart[]) => {
        trackPart(into, chunk);
        if (chunk.type === "error" || chunk.type === "abort") ended = true;
    };
    return new TransformStream({
        transform(chunk, controller) {
            track(chunk, parts);
            if (chunk.type === "finish") held = chunk;
            else controller.enqueue(chunk);
        },
        async flush(controller) {
            if (!held || ended) {
                if (held) controller.enqueue(held);
                return;
            }
            // Text written before the last tool calls is not the answer to them.
            const cutOff = held.finishReason === "tool-calls" && !endsOnCard(parts);
            if (answeredNothing(parts) || cutOff) {
                let extra: ReadableStream<UIMessageChunk> | null = null;
                let asked = true;
                try {
                    extra = await more();
                    asked = extra !== null;
                } catch (error) {
                    console.error(
                        "polar: could not ask for the answer after the tool steps",
                        error
                    );
                }
                let out: UIMessageChunk = held;
                const added: AnswerPart[] = [{ type: "text", text: "" }];
                if (extra) {
                    const reader = extra.getReader();
                    for (;;) {
                        const next = await reader.read();
                        if (next.done) break;
                        if (next.value.type === "start" || next.value.type === "finish") continue;
                        track(next.value, added);
                        controller.enqueue(next.value);
                    }
                    if (finished) out = await finished(held).catch(() => held!);
                }
                // `more` answers null for a run that was stopped.
                if (asked && !ended && answeredNothing(added)) {
                    const why = await reason?.().catch(() => "empty" as const);
                    controller.enqueue({
                        type: FAILURE_PART,
                        data: { code: "no_answer", reason: why ?? "empty" }
                    });
                }
                controller.enqueue(out);
                return;
            }
            controller.enqueue(held);
        }
    });
}
