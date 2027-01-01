import { describe, expect, it } from "vitest";
import { wholeAnswer } from "@/lib/polar/chatgpt-plan/model";

const stream = (...events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

describe("one answer out of the plan's stream", () => {
    it("takes the items that closed when the last event carries none", () => {
        const item = { type: "message", id: "m" };
        const whole = wholeAnswer(
            stream({ type: "response.output_item.done", item }, { type: "response.completed", response: { output: [] } })
        );
        expect(whole).toEqual({ status: 200, body: { output: [item] } });
    });

    it("keeps a failure, and a cut stream, failures", () => {
        const failed = stream({ type: "response.failed", response: { error: { message: "no" } } });
        expect(wholeAnswer(failed)).toEqual({ status: 502, body: { error: { message: "no" } } });
        expect(wholeAnswer(stream({ type: "response.created" })).status).toBe(502);
    });
});
