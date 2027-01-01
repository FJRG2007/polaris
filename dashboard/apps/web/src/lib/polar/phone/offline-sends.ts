/**
 * Replies to an agent written with no network. Each keeps the id it was first
 * sent with, so the server answers a second delivery without sending it again.
 * Only messages are kept: an approval, a purchase or a merge never waits here.
 */

import { z } from "zod";
import type { QueueSendResult } from "@/lib/offline/outbox";
import { appWrites, registerWriteKind } from "@/lib/offline/app-writes";

export const PROMPT_KIND = "polar-prompt";

const payloadSchema = z.object({
    sessionId: z.string(),
    text: z.string(),
    attachments: z.array(z.string()),
    mentions: z.unknown()
});
export type WaitingPrompt = z.infer<typeof payloadSchema>;

const answerSchema = z.object({
    value: z.object({ error: z.string().optional(), held: z.boolean().optional() })
});

export function waitingPrompt(payload: unknown): WaitingPrompt | null {
    const parsed = payloadSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
}

/** False where this browser keeps nothing: the words then stay in the box. */
export async function keepPrompt(clientKey: string, prompt: WaitingPrompt): Promise<boolean> {
    const kept = await appWrites.enqueue({
        key: clientKey,
        kind: PROMPT_KIND,
        target: prompt.sessionId,
        payload: prompt
    });
    appWrites.flush();
    return kept;
}

registerWriteKind(PROMPT_KIND, async (entry): Promise<QueueSendResult> => {
    const prompt = waitingPrompt(entry.payload);
    if (!prompt) return { refused: "" };
    try {
        const response = await fetch("/api/polar/code/prompt", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...prompt, clientKey: entry.key, later: true })
        });
        if (!response.ok) return "unreachable";
        const answer = answerSchema.safeParse(await response.json());
        if (!answer.success) return "unreachable";
        const { error, held } = answer.data.value;
        if (held) return "held";
        return error ? { refused: error } : { sent: prompt.sessionId };
    } catch {
        return "unreachable";
    }
});
