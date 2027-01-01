/**
 * What an answer cut before its finish spent, by estimate: the provider's own
 * count arrives with the finish, so a stopped or abandoned answer has none and
 * would be free. About four characters a token; files are left out. Pure.
 */

import type { ModelMessage } from "ai";

export function estimatedUsage(
    messages: readonly ModelMessage[],
    written: number,
    system = ""
): { inputTokens: number; outputTokens: number } {
    let read = system.length;
    for (const message of messages) {
        if (typeof message.content === "string") read += message.content.length;
        else
            for (const part of message.content)
                if (part.type === "text") read += part.text.length;
    }
    return { inputTokens: Math.ceil(read / 4), outputTokens: Math.ceil(written / 4) };
}
