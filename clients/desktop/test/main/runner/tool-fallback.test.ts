import { describe, expect, it } from "vitest";
import * as fallback from "@/main/runner/tool-fallback";

const TURN_ID = "7d4f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c";

const TOOLS = [
    {
        name: "create_task",
        parameters: {
            type: "object",
            properties: {
                title: { type: "string", minLength: 1, maxLength: 200 },
                priority: { type: "string", enum: ["low", "high"] },
                due: { type: ["string", "null"] },
                tags: { type: "array", items: { type: "string" }, maxItems: 5 }
            },
            required: ["title"],
            additionalProperties: false
        }
    },
    { name: "list_tasks", parameters: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100 } } } }
];

describe("repairJson", () => {
    it("reads strict JSON as it is", () => {
        expect(fallback.repairJson("{\"name\": \"a\", \"arguments\": {\"n\": 1.5e2}}")).toEqual({ name: "a", arguments: { n: 150 } });
    });

    it("mends the slips small models make", () => {
        expect(fallback.repairJson("```json\n{\"name\": \"a\", \"arguments\": {\"n\": 1,},}\n```")).toEqual({ name: "a", arguments: { n: 1 } });
        expect(fallback.repairJson("{'name': 'a', 'arguments': {'q': 'it\\'s \"x\"'}}")).toEqual({ name: "a", arguments: { q: "it's \"x\"" } });
        expect(fallback.repairJson("{name: \"a\", arguments: {done: True, none: None, neg: -3}}")).toEqual({ name: "a", arguments: { done: true, none: null, neg: -3 } });
        expect(fallback.repairJson("{\"name\": \"a\", \"arguments\": {\"n\": 1}")).toEqual({ name: "a", arguments: { n: 1 } });
        expect(fallback.repairJson("Sure: {\"name\": \"a\"} and more")).toEqual({ name: "a" });
    });

    it("never guesses what it cannot read", () => {
        expect(fallback.repairJson("no json here")).toBeNull();
        expect(fallback.repairJson("{\"a\": undefined}")).toBeNull();
        expect(fallback.repairJson("{\"a\": [1, 2}")).toBeNull();
    });
});

describe("satisfiesSchema", () => {
    const schema = TOOLS[0]!.parameters;

    it("passes arguments that follow the schema", () => {
        expect(fallback.satisfiesSchema(schema, { title: "Write", priority: "high", due: null, tags: ["a"] })).toBe(true);
    });

    it("refuses a missing, mistyped, unknown or out-of-range field", () => {
        expect(fallback.satisfiesSchema(schema, {})).toBe(false);
        expect(fallback.satisfiesSchema(schema, { title: 3 })).toBe(false);
        expect(fallback.satisfiesSchema(schema, { title: "a", priority: "urgent" })).toBe(false);
        expect(fallback.satisfiesSchema(schema, { title: "a", extra: 1 })).toBe(false);
        expect(fallback.satisfiesSchema(schema, { title: "" })).toBe(false);
        expect(fallback.satisfiesSchema(schema, { title: "a", tags: ["1", "2", "3", "4", "5", "6"] })).toBe(false);
        expect(fallback.satisfiesSchema(TOOLS[1]!.parameters, { limit: 2.5 })).toBe(false);
        expect(fallback.satisfiesSchema(TOOLS[1]!.parameters, { limit: 0 })).toBe(false);
    });
});

describe("readToolCalls", () => {
    it("reads well-formed calls and the words around them", () => {
        const read = fallback.readToolCalls(
            "I will add it.\n<tool_call>\n{\"name\": \"create_task\", \"arguments\": {\"title\": \"Buy milk\"}}\n</tool_call>\n<tool_call>{\"name\": \"list_tasks\", \"arguments\": \"{\\\"limit\\\": 3}\"}</tool_call>",
            TOOLS,
            TURN_ID
        );
        expect(read.text).toBe("I will add it.");
        expect(read.refused).toBe(0);
        expect(read.calls).toEqual([
            { kind: "tool-call", callId: `${TURN_ID}-fallback-0`, name: "create_task", input: { title: "Buy milk" } },
            { kind: "tool-call", callId: `${TURN_ID}-fallback-1`, name: "list_tasks", input: { limit: 3 } }
        ]);
    });

    it("repairs a block the model left open at the end", () => {
        const read = fallback.readToolCalls("<tool_call>{'name': 'list_tasks', 'arguments': {limit: 4,}", TOOLS, TURN_ID);
        expect(read.calls).toEqual([{ kind: "tool-call", callId: `${TURN_ID}-fallback-0`, name: "list_tasks", input: { limit: 4 } }]);
    });

    it("refuses a tool that was not offered and a call that breaks its schema", () => {
        const read = fallback.readToolCalls(
            "<tool_call>{\"name\": \"delete_everything\", \"arguments\": {}}</tool_call><tool_call>{\"name\": \"create_task\", \"arguments\": {\"title\": \"a\", \"cmd\": \"rm -rf /\"}}</tool_call>",
            TOOLS,
            TURN_ID
        );
        expect(read.calls).toEqual([]);
        expect(read.refused).toBe(2);
    });

    it("drops keys that reach an object's prototype", () => {
        const read = fallback.readToolCalls(
            "<tool_call>{\"name\": \"list_tasks\", \"arguments\": {\"__proto__\": {\"polluted\": true}, \"constructor\": {\"prototype\": {\"x\": 1}}, \"limit\": 1}}</tool_call>",
            TOOLS,
            TURN_ID
        );
        expect(read.calls).toEqual([{ kind: "tool-call", callId: `${TURN_ID}-fallback-0`, name: "list_tasks", input: { limit: 1 } }]);
        expect(({} as { polluted?: unknown; }).polluted).toBeUndefined();
    });

    it("refuses an oversized block, too deep a value, and calls past the limit", () => {
        const big = `<tool_call>{"name": "create_task", "arguments": {"title": "${"a".repeat(fallback.FALLBACK_LIMITS.blockChars)}"}}</tool_call>`;
        expect(fallback.readToolCalls(big, TOOLS, TURN_ID)).toMatchObject({ calls: [], refused: 1 });
        const deep = `<tool_call>{"name": "list_tasks", "arguments": {"limit": 1, "x": ${"[".repeat(100)}${"]".repeat(100)}}}</tool_call>`;
        expect(fallback.readToolCalls(deep, TOOLS, TURN_ID)).toMatchObject({ calls: [], refused: 1 });
        const many = "<tool_call>{\"name\": \"list_tasks\", \"arguments\": {}}</tool_call>".repeat(fallback.FALLBACK_LIMITS.calls + 4);
        const read = fallback.readToolCalls(many, TOOLS, TURN_ID);
        expect(read.calls).toHaveLength(fallback.FALLBACK_LIMITS.calls);
        expect(read.refused).toBe(4);
    });
});

describe("ToolTextFilter", () => {
    it("shows the words before the first call at once, even when the tag is split across pieces", () => {
        const filter = new fallback.ToolTextFilter();
        expect(filter.push("Checking <to")).toBe("Checking ");
        expect(filter.push("ol_call>{\"name\": \"list_tasks\"")).toBe("");
        expect(filter.push(", \"arguments\": {}}</tool_call>")).toBe("");
        expect(filter.finish(TOOLS, TURN_ID)).toMatchObject({ text: "", calls: [{ name: "list_tasks", input: {} }] });
    });

    it("lets a tail that only looked like the tag through", () => {
        const filter = new fallback.ToolTextFilter();
        expect(filter.push("a <b>")).toBe("a <b>");
        expect(filter.push("x <to")).toBe("x ");
        expect(filter.push("ken")).toBe("<token");
        expect(filter.push(" <")).toBe(" ");
        expect(filter.finish(TOOLS, TURN_ID)).toEqual({ text: "<", calls: [], refused: 0 });
    });

    it("offers the tools in the prompt in the format it reads back", () => {
        const prompt = fallback.toolPrompt(TOOLS);
        expect(prompt).toContain(fallback.TOOL_CALL_OPEN);
        expect(prompt).toContain("\"create_task\"");
    });
});
