/**
 * One spoken turn with Polar from a wrist: the Quick AI run (Polar's model, no
 * tools, nothing stored, the same ceilings), handed on as plain text so the
 * watch can start saying the first sentence while the rest is written.
 *
 * Server-only.
 */

import { WristRefusal } from "@/lib/polar/wrist/auth";
import { lastPolarChoice } from "@/lib/polar/turn-plan";
import { streamQuickAnswer } from "@/lib/polar/quick-ask-service";

/** The words out of the chat stream's events. Pure, and safe on a line cut anywhere. */
export function textOfStream(): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pending = "";
    return new TransformStream({
        transform(chunk, controller) {
            pending += decoder.decode(chunk, { stream: true });
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
                if (!line.startsWith("data:")) continue;
                try {
                    const part = JSON.parse(line.slice(5)) as { type?: unknown; delta?: unknown };
                    if (part.type === "text-delta" && typeof part.delta === "string")
                        controller.enqueue(encoder.encode(part.delta));
                } catch {
                    // "[DONE]" and anything else that is not an event.
                }
            }
        }
    });
}

export async function wristTalk(
    userId: string,
    turns: readonly { role: "user" | "assistant"; text: string }[],
    signal: AbortSignal
): Promise<Response> {
    const answer = await streamQuickAnswer({ userId, turns, choice: await lastPolarChoice(userId), signal });
    if (typeof answer === "string") throw new WristRefusal(409, "no_model");
    if (!(answer instanceof Response)) throw new WristRefusal(429, "usage_limit");
    return new Response(answer.body!.pipeThrough(textOfStream()), {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
}
