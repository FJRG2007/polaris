/** The computer steps of the newest answer, in order. Pure. */

import type { UIMessage } from "ai";
import { isComputerTool } from "@/lib/polar/computer-steps";

export interface ComputerPart {
    readonly callId: string;
    readonly name: string;
    readonly input: unknown;
    readonly done: boolean;
}

export function computerParts(messages: readonly UIMessage[]): ComputerPart[] {
    const last = messages.at(-1);
    if (last?.role !== "assistant") return [];
    return last.parts.flatMap((part) => {
        const name = "toolName" in part ? String(part.toolName) : part.type.replace(/^tool-/, "");
        if (!isComputerTool(name) || !("toolCallId" in part)) return [];
        const state = "state" in part ? part.state : "";
        return [{
            callId: String(part.toolCallId),
            name,
            input: "input" in part ? part.input : undefined,
            done: state === "output-available" || state === "output-error" || state === "output-denied"
        }];
    });
}
