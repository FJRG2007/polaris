import { describe, expect, it } from "vitest";
import { copilotTurnHeaders } from "@/lib/agents/signin-copilot";

const body = (value: object) => copilotTurnHeaders(JSON.stringify(value));

describe("what a Copilot request says about itself", () => {
    it("is the person's when their message ends it", () => {
        expect(body({ messages: [{ role: "user", content: "hi" }] })).toEqual({ "x-initiator": "user" });
    });

    it("is the agent's after a tool result, on both APIs", () => {
        const chat = { messages: [{ role: "user", content: "hi" }, { role: "tool", content: "ok" }] };
        const responses = { input: [{ role: "user", content: [] }, { type: "function_call_output", output: "ok" }] };
        expect(body(chat)).toEqual({ "x-initiator": "agent" });
        expect(body(responses)).toEqual({ "x-initiator": "agent" });
    });

    it("declares a picture wherever it travels", () => {
        const chat = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:," } }] }] };
        const responses = { input: [{ type: "function_call_output", output: [{ type: "input_image" }] }] };
        expect(body(chat)["Copilot-Vision-Request"]).toBe("true");
        expect(body(responses)["Copilot-Vision-Request"]).toBe("true");
    });

    it("says nothing about a body it cannot read", () => {
        expect(copilotTurnHeaders("not json")).toEqual({});
    });
});
