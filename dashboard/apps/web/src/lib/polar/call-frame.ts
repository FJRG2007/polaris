/**
 * The picture a voice call's camera or shared screen showed as something was
 * said, added to what the model reads for that turn. It is never part of the
 * stored chat: a picture is kept only when the person asks for one.
 */

import type { ModelMessage } from "ai";

/** The messages with the frame on the newest one of the person's. Pure. */
export function withCallFrame(
    messages: readonly ModelMessage[],
    frame: string | null
): ModelMessage[] {
    const at = frame ? messages.map((message) => message.role).lastIndexOf("user") : -1;
    const message = messages[at];
    if (!frame || message?.role !== "user") return [...messages];
    const said =
        typeof message.content === "string"
            ? [{ type: "text" as const, text: message.content }]
            : message.content;
    const picture = {
        type: "image" as const,
        image: frame.slice(frame.indexOf(",") + 1),
        mediaType: "image/jpeg"
    };
    return messages.map((entry, index) =>
        index === at ? { ...message, content: [...said, picture] } : entry
    );
}
