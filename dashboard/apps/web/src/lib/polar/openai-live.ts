/**
 * A GPT-Live session, opened here on the person's own OpenAI key: the browser
 * sends its WebRTC offer, this posts it with the session to
 * `POST /v1/live/sessions` and hands back the answer
 * (developers.openai.com/api/docs/guides/voice-webrtc?api=live). The key never
 * leaves the server, and delegation is left to the client: what needs Polar's
 * tools comes back to the page and runs as a turn of the chat.
 *
 * Server-only.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import type { LiveGrant } from "@/lib/polar/live-voice";

export const LIVE_SESSIONS_URL = "https://api.openai.com/v1/live/sessions";
const CREATE_TIMEOUT_MS = 20_000;

const answerSchema = z.object({ transport: z.object({ sdp: z.string().min(1) }) });

export async function createLiveSession(input: {
    apiKey: string;
    userId: string;
    model: string;
    voice: string;
    sdp: string;
    instructions: string;
    onRefused?: (status: number) => void;
    fetch?: typeof fetch;
}): Promise<Extract<LiveGrant, { protocol: "live" }> | null> {
    try {
        const response = await (input.fetch ?? fetch)(LIVE_SESSIONS_URL, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${input.apiKey}`,
                "Content-Type": "application/json",
                // A stable stand-in for the person, never who they are.
                "OpenAI-Safety-Identifier": createHash("sha256")
                    .update(input.userId)
                    .digest("hex")
                    .slice(0, 64)
            },
            body: JSON.stringify({
                session: {
                    model: input.model,
                    instructions: input.instructions,
                    audio: { output: { voice: input.voice } },
                    delegation: { type: "client" }
                },
                transport: { type: "webrtc", sdp: input.sdp }
            }),
            signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
            cache: "no-store"
        });
        if (!response.ok) {
            // The status only: the error body may quote the request.
            console.warn(`polar: OpenAI refused a GPT-Live session (${response.status})`);
            input.onRefused?.(response.status);
            return null;
        }
        const parsed = answerSchema.safeParse(await response.json());
        if (!parsed.success) return null;
        return {
            provider: "openai",
            protocol: "live",
            sdp: parsed.data.transport.sdp,
            model: input.model,
            expiresAt: Math.floor(Date.now() / 1000) + 60
        };
    } catch (error) {
        console.warn("polar: no GPT-Live session", error instanceof Error ? error.name : "error");
        return null;
    }
}
