/**
 * What the pages of connectors left for the model (`ui/update-model-context`),
 * added to what it reads for this turn and never to the stored chat. It is a
 * server's own text, so it goes in fenced, as a tool's answer does.
 */

import type { ModelMessage } from "ai";
import type { AppNote } from "@/lib/polar/connectors/app-shared";
import { fenceConnectorOutput } from "@/lib/polar/connectors/policy";

/** The messages with the notes on the newest one of the person's. Pure. */
export function withAppNotes(
    messages: readonly ModelMessage[],
    notes: readonly AppNote[]
): ModelMessage[] {
    const said = notes.filter((note) => note.text.trim());
    const at = messages.map((message) => message.role).lastIndexOf("user");
    const message = messages[at];
    if (said.length === 0 || message?.role !== "user") return [...messages];
    const written =
        typeof message.content === "string"
            ? [{ type: "text" as const, text: message.content }]
            : message.content;
    const text = [
        "What the connector views open in this chat show right now, as their servers wrote it:",
        ...said.map((note) => fenceConnectorOutput(note.connector, note.text))
    ].join("\n");
    return messages.map((entry, index) =>
        index === at
            ? { ...message, content: [...written, { type: "text" as const, text }] }
            : entry
    );
}
