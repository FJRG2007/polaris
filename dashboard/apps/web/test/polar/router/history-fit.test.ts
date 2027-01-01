import { describe, expect, it } from "vitest";
import { fitHistory, fittedCallId, ORIGIN_KEY, originOf } from "@/lib/polar/router/history-fit";

const history = (id: string) => [
    { role: "user", content: [{ type: "text" }] },
    {
        role: "assistant",
        content: [
            { type: "text", providerOptions: { openai: { itemId: "msg_1", phase: "final_answer" } } },
            { type: "tool-call", toolCallId: id }
        ]
    },
    { role: "tool", content: [{ type: "tool-result", toolCallId: id }] },
    { role: "user", content: [{ type: "text" }] }
];

const ids = (prompt: ReturnType<typeof history>) =>
    prompt.flatMap((message) => message.content.flatMap((part) => ("toolCallId" in part ? [part.toolCallId] : [])));

describe("a history read by another provider", () => {
    it("gives Mistral a nine character id, the same on the call and its result", () => {
        const [call, result] = ids(fitHistory(history("toolu_01AbCdEfGhIjKlMn"), "mistral", "mistral-large"));
        expect(call).toMatch(/^[a-zA-Z0-9]{9}$/);
        expect(result).toBe(call);
    });

    it("rewrites an id others refuse and leaves a plain one alone", () => {
        expect(fittedCallId("functions.bash:0", false)).toMatch(/^call_[a-f0-9]{24}$/);
        expect(fittedCallId("toolu_01AbCd", false)).toBe("toolu_01AbCd");
    });

    it("drops an earlier answer's stored item id and nothing else of it", () => {
        const fitted = fitHistory(history("call_1"), "openai", "gpt-5");
        expect(fitted[1]!.content[0]).toEqual({
            type: "text",
            providerOptions: { openai: { phase: "final_answer" } }
        });
    });

    it("keeps the item ids of the turn still being written", () => {
        const turn = history("call_1").slice(0, 3);
        expect(fitHistory(turn, "openai", "gpt-5")).toBe(turn);
    });
});

describe("a ChatGPT plan's own reasoning", () => {
    it("goes back on the next turn", () => {
        const plan = "chatgpt-plan:one";
        const { from, at } = originOf(plan, "gpt-5.5", undefined);
        const reasoning = { type: "reasoning", providerOptions: { [ORIGIN_KEY]: { from, at } } };
        const prompt = [
            { role: "assistant", content: [reasoning] },
            { role: "user", content: [{ type: "text" }] }
        ];
        expect(fitHistory(prompt, plan, "gpt-5.5", { at })).toBe(prompt);
    });
});
