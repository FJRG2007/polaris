/**
 * Prompt compression: what each mode saves, that the newest user turn and
 * every tool call's pairing with its result are never altered, that the
 * summary runs only on the summarizer the caller passes, and the headers.
 */

import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import {
    compressMessages,
    compressModeOf,
    compressionHeaders,
    estimateTokens,
    losslessCompress,
    requestedCompression,
    staleMiddle
} from "@/lib/polar/quality/compress";

const long = (word: string, times: number) => Array.from({ length: times }, () => word).join(" ");

/** A long conversation with tool work in its middle. */
function conversation(): ModelMessage[] {
    const messages: ModelMessage[] = [{ role: "system", content: "Be brief." }, { role: "user", content: "Plan my trip to Kyoto." }];
    for (let turn = 0; turn < 6; turn++) {
        messages.push({
            role: "assistant",
            content: [
                { type: "text", text: `${long("planning", 400)}   \n\n\n\n` },
                { type: "tool-call", toolCallId: `c${turn}`, toolName: "search", input: { q: `kyoto ${turn}` } }
            ]
        });
        messages.push({
            role: "tool",
            content: [{ type: "tool-result", toolCallId: `c${turn}`, toolName: "search", output: { type: "text", value: long("temple", 300) } }]
        });
        messages.push({
            role: "user",
            content: [
                { type: "text", text: `Next part ${turn}.   ` },
                { type: "image", image: "x".repeat(30_000), mediaType: "image/png" }
            ]
        });
    }
    messages.push({ role: "assistant", content: [{ type: "tool-call", toolCallId: "last", toolName: "search", input: { q: "now" } }] });
    messages.push({ role: "tool", content: [{ type: "tool-result", toolCallId: "last", toolName: "search", output: { type: "text", value: long("temple", 300) } }] });
    return messages;
}

/** Every call id with its result's id, in order. */
function pairs(messages: readonly ModelMessage[]): string[] {
    const out: string[] = [];
    for (const message of messages) {
        if (typeof message.content === "string") continue;
        for (const part of message.content as Array<{ type: string; toolCallId?: string; toolName?: string }>) {
            if (part.type === "tool-call" || part.type === "tool-result") out.push(`${part.type}:${part.toolCallId}:${part.toolName}`);
        }
    }
    return out;
}

const lastUser = (messages: readonly ModelMessage[]) => {
    const at = messages.map((message) => message.role).lastIndexOf("user");
    return messages.slice(at);
};

describe("modes", () => {
    it("reads the header", () => {
        expect(requestedCompression(new Headers({ "X-Polar-Compress": "aggressive" }))).toBe("aggressive");
        expect(requestedCompression(new Headers({ "x-polar-compress": "lossless" }))).toBe("lossless");
        expect(requestedCompression(new Headers({ "X-Polar-Compress": "nonsense" }))).toBeNull();
        expect(compressModeOf("true")).toBe("standard");
        expect(compressModeOf("0")).toBe("off");
        expect(requestedCompression(new Headers())).toBeNull();
    });

    it("off changes nothing and reports nothing", async () => {
        const messages = conversation();
        const result = await compressMessages(messages, "off");
        expect(result.messages).toEqual(messages);
        expect(result.savedTokens).toBe(0);
        expect(compressionHeaders(result)).toEqual({});
    });
});

describe("lossless", () => {
    it("saves tokens on whitespace, repeated tool results and old images", async () => {
        const messages = conversation();
        const result = await compressMessages(messages, "lossless");
        expect(result.savedTokens).toBeGreaterThan(0);
        expect(estimateTokens(result.messages)).toBeLessThan(estimateTokens(messages));
        const flat = JSON.stringify(result.messages);
        expect(flat).toContain("An image was here");
        expect(flat).toContain("Same result as the later call last");
        // The two newest turns keep their images.
        const images = result.messages.flatMap((message) =>
            typeof message.content === "string" ? [] : (message.content as Array<{ type: string }>).filter((part) => part.type === "image")
        );
        expect(images).toHaveLength(2);
    });

    it("never alters the newest user turn or a tool pairing", async () => {
        const messages = conversation();
        const before = structuredClone(lastUser(messages));
        for (const mode of ["lossless", "standard", "aggressive"] as const) {
            const result = await compressMessages(messages, mode, async () => "A short summary.");
            expect(lastUser(result.messages)).toEqual(before);
            const kept = pairs(result.messages);
            // Every call still meets its result, in order; a summarized middle
            // takes both away together.
            for (let index = 0; index < kept.length; index += 2) {
                expect(kept[index]!.replace("tool-call", "")).toBe(kept[index + 1]!.replace("tool-result", ""));
            }
            expect(kept.slice(-2)).toEqual(pairs(messages).slice(-2));
        }
        // The input itself is never changed.
        expect(lastUser(messages)).toEqual(before);
    });

    it("keeps the same objects where nothing changed", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "a" },
            { role: "assistant", content: "b" },
            { role: "user", content: "c" }
        ];
        const out = losslessCompress(messages);
        expect(out[0]).toBe(messages[0]);
        expect(out[1]).toBe(messages[1]);
    });
});

describe("standard and aggressive", () => {
    it("summarize the stale middle with the summarizer given, and say so", async () => {
        const messages = conversation();
        const summarize = vi.fn(async ({ prompt }: { system: string; prompt: string }) => {
            expect(prompt).toContain("planning");
            return "They are planning Kyoto; searched temples.";
        });
        const standard = await compressMessages(messages, "standard", summarize);
        const aggressive = await compressMessages(messages, "aggressive", summarize);
        expect(summarize).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(standard.messages)).toContain("Summary of the earlier conversation");
        expect(aggressive.savedTokens).toBeGreaterThan(standard.savedTokens);
        expect(standard.savedTokens).toBeGreaterThan((await compressMessages(messages, "lossless")).savedTokens);
        // The first request and the system prompt stay.
        expect(standard.messages[0]).toEqual(messages[0]);
        expect(standard.messages[1]).toEqual(messages[1]);
        expect(compressionHeaders(standard)).toMatchObject({
            "X-Polar-Compress": "standard",
            "X-Polar-Compress-Saved-Tokens": String(standard.savedTokens)
        });
    });

    it("cuts only at a person's message", () => {
        const messages = conversation();
        const middle = staleMiddle(messages, "standard")!;
        expect(messages[middle.end]!.role).toBe("user");
        expect(messages[middle.start - 1]!.role).toBe("user");
    });

    it("leaves a short conversation and a failed summary at the lossless result", async () => {
        const short: ModelMessage[] = [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
            { role: "user", content: "bye" }
        ];
        const summarize = vi.fn(async () => "never");
        expect((await compressMessages(short, "aggressive", summarize)).messages).toEqual(short);
        expect(summarize).not.toHaveBeenCalled();
        const failing = await compressMessages(conversation(), "standard", async () => {
            throw new Error("down");
        });
        expect(failing.messages).toEqual(losslessCompress(conversation()));
    });

    it("needs no summarizer to stay lossless", async () => {
        const result = await compressMessages(conversation(), "aggressive");
        expect(result.messages).toEqual(losslessCompress(conversation()));
    });
});
