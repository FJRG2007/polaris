/**
 * Tool calls written as text are read back into real calls, in every dialect
 * the open models write, only for tools the request offered and only with
 * arguments that match the tool's schema; everything else stays text.
 */

import { describe, expect, it } from "vitest";
import { RESCUE_SCAN_MOST, rescueToolCalls, toolIndex } from "@/lib/polar/quality/tool-rescue";
import { balancedEnd, matchesSchema, parseLenientJson, valueForSchema } from "@/lib/polar/quality/json-repair";

const tools = toolIndex([
    {
        name: "get_weather",
        inputSchema: {
            type: "object",
            properties: { city: { type: "string" }, days: { type: "integer" } },
            required: ["city"],
            additionalProperties: false
        }
    },
    { name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
    { name: "ping", inputSchema: { type: "object", properties: {} } }
]);

const one = (text: string) => rescueToolCalls(text, tools);
const input = (text: string, at = 0) => JSON.parse(one(text)!.calls[at]!.input) as unknown;

describe("dialects", () => {
    it("reads Llama's <function=NAME>{json}</function>", () => {
        const found = one('Let me check.\n<function=get_weather>{"city": "Madrid"}</function>');
        expect(found?.calls).toEqual([{ toolName: "get_weather", input: '{"city":"Madrid"}' }]);
        expect(found?.text).toBe("Let me check.");
    });

    it("reads Groq's <function=NAME{json}</function>, with no >", () => {
        expect(input('<function=search{"query": "polaris"}</function>')).toEqual({ query: "polaris" });
    });

    it("reads an unclosed <function=...> and keeps the words after it", () => {
        const found = one('<function=search>{"query": "a"} and then I will answer.');
        expect(found?.calls[0]?.toolName).toBe("search");
        expect(found?.text).toBe(" and then I will answer.");
    });

    it("reads Hermes <tool_call> JSON, arguments as an object or a string", () => {
        expect(input('<tool_call>\n{"name": "get_weather", "arguments": {"city": "Lima"}}\n</tool_call>')).toEqual({ city: "Lima" });
        expect(input('<tool_call>{"name": "search", "arguments": "{\\"query\\": \\"x\\"}"}</tool_call>')).toEqual({ query: "x" });
    });

    it("reads Qwen's XML function inside <tool_call>, typing parameters by the schema", () => {
        const text =
            "<tool_call>\n<function=get_weather>\n<parameter=city>\nSan José\n</parameter>\n<parameter=days>\n3\n</parameter>\n</function>\n</tool_call>";
        expect(input(text)).toEqual({ city: "San José", days: 3 });
    });

    it("reads Anthropic's <function_calls><invoke> blocks, several at once", () => {
        const text = [
            "Checking both.",
            "<function_calls>",
            '<invoke name="get_weather"><parameter name="city">Oslo</parameter></invoke>',
            '<invoke name="search">',
            '<parameter name="query">fjords</parameter>',
            "</invoke>",
            "</function_calls>"
        ].join("\n");
        const found = one(text);
        expect(found?.calls.map((call) => call.toolName)).toEqual(["get_weather", "search"]);
        expect(found?.text).toBe("Checking both.");
    });

    it("reads a bare <invoke> without the wrapper", () => {
        expect(input('<invoke name="ping"></invoke>')).toEqual({});
    });

    it("reads Mistral's [TOOL_CALLS]", () => {
        expect(input('[TOOL_CALLS][{"name": "search", "arguments": {"query": "q"}}]')).toEqual({ query: "q" });
    });

    it("reads an answer that is only a call, plain or fenced, one or several", () => {
        expect(input('{"name": "search", "arguments": {"query": "z"}}')).toEqual({ query: "z" });
        expect(input('```json\n{"name": "search", "parameters": {"query": "z"}}\n```')).toEqual({ query: "z" });
        const many = one('[{"name": "ping", "arguments": {}}, {"name": "search", "arguments": {"query": "y"}}]');
        expect(many?.calls.map((call) => call.toolName)).toEqual(["ping", "search"]);
        expect(many?.text).toBe("");
    });

    it("reads OpenAI's {type, function} shape and the functions. prefix", () => {
        expect(input('{"type": "function", "function": {"name": "functions.search", "arguments": "{\\"query\\":\\"o\\"}"}}')).toEqual({
            query: "o"
        });
    });

    it("repairs JSON a model wrote by hand", () => {
        expect(input("<function=get_weather>{city: 'Rome', days: 2,}</function>")).toEqual({ city: "Rome", days: 2 });
        expect(input("<tool_call>{'name': 'search', 'arguments': {'query': 'a', }}</tool_call>")).toEqual({ query: "a" });
    });
});

describe("what stays text", () => {
    it("leaves a call to a tool the request did not offer", () => {
        expect(one('<function=delete_everything>{"really": true}</function>')).toBeNull();
        expect(one('<tool_call>{"name": "rm", "arguments": {}}</tool_call>')).toBeNull();
    });

    it("rescues the known call and leaves the unknown one as written", () => {
        const found = one('<function=nope>{}</function>\n<function=ping>{}</function>');
        expect(found?.calls.map((call) => call.toolName)).toEqual(["ping"]);
        expect(found?.text).toBe("<function=nope>{}</function>");
    });

    it("leaves arguments that do not match the schema", () => {
        expect(one('<function=get_weather>{"days": 2}</function>')).toBeNull(); // city required
        expect(one('<function=get_weather>{"city": 4}</function>')).toBeNull(); // wrong type
        expect(one('<function=get_weather>{"city": "x", "extra": 1}</function>')).toBeNull(); // no extras
        expect(one('<function=get_weather>{"city": "x", "days": 1.5}</function>')).toBeNull(); // not an integer
    });

    it("leaves JSON that does not read, and prose with no call", () => {
        expect(one("<function=search>{query: }</function>")).toBeNull();
        expect(one("Use `<tool_call>` to call a tool.")).toBeNull();
        expect(one('{"answer": 42}')).toBeNull();
        expect(one("Plain words.")).toBeNull();
    });

    it("needs offered tools", () => {
        expect(rescueToolCalls('<function=ping>{}</function>', new Map())).toBeNull();
    });
});

describe("pathological input", () => {
    it("gives up on text past the cap", () => {
        const big = `${"x".repeat(RESCUE_SCAN_MOST)}<function=ping>{}</function>`;
        expect(one(big)).toBeNull();
    });

    it("reads thousands of unclosed openings in linear time", () => {
        const text = "<tool_call>{\"a\": <function=ping{".repeat(1_500);
        const started = performance.now();
        expect(one(text)).toBeNull();
        expect(performance.now() - started).toBeLessThan(1_500);
    });

    it("reads deeply nested and unclosed tags without failing", () => {
        const nested = `${"<function_calls><invoke name=\"ping\">".repeat(500)}${"</invoke></function_calls>".repeat(10)}`;
        const started = performance.now();
        expect(() => one(nested)).not.toThrow();
        expect(performance.now() - started).toBeLessThan(1_500);
        const deep = `<function=search>${"{\"query\":".repeat(5_000)}"x"${"}".repeat(5_000)}</function>`;
        expect(one(deep)).toBeNull();
    });

    it("reads a long run of quotes and braces quickly", () => {
        const text = `<function=search>{"query": "${"\\\"{[".repeat(20_000)}"}</function>`;
        const started = performance.now();
        one(text);
        expect(performance.now() - started).toBeLessThan(1_500);
    });
});

describe("lenient JSON", () => {
    it("reads what models get wrong and nothing looser", () => {
        expect(parseLenientJson("{a: 1, 'b': [True, None,],}")).toEqual({ ok: true, value: { a: 1, b: [true, null] } });
        expect(parseLenientJson("{a: 1} trailing")).toEqual({ ok: false });
        expect(parseLenientJson("")).toEqual({ ok: false });
        // Past the depth cap, once the strict reader has refused it.
        expect(parseLenientJson(`${"[".repeat(100)}1,${"]".repeat(100)}`)).toEqual({ ok: false });
    });

    it("keeps __proto__ a plain key", () => {
        const read = parseLenientJson("{__proto__: {polluted: 1}, a: 1,}");
        expect(read.ok).toBe(true);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it("finds where an object ends, respecting strings, within a limit", () => {
        expect(balancedEnd('{"a": "}"} rest', 0)).toBe(10);
        expect(balancedEnd('{"a": 1', 0)).toBe(-1);
        expect(balancedEnd('{"a": 1}', 0, 4)).toBe(-1);
    });

    it("checks the schema keywords tools use", () => {
        expect(matchesSchema({ a: "x" }, { anyOf: [{ type: "object" }, { type: "string" }] })).toBe(true);
        expect(matchesSchema("z", { enum: ["x", "y"] })).toBe(false);
        expect(matchesSchema([1, "2"], { type: "array", items: { type: "number" } })).toBe(false);
        expect(matchesSchema(null, { type: "string", nullable: true })).toBe(true);
        expect(matchesSchema({ a: 1 }, true)).toBe(true);
    });

    it("types a written parameter by its schema", () => {
        expect(valueForSchema("5", { type: "number" })).toBe(5);
        expect(valueForSchema("true", { type: "boolean" })).toBe(true);
        expect(valueForSchema('["a"]', { type: "array" })).toEqual(["a"]);
        expect(valueForSchema("5", { type: "string" })).toBe("5");
        expect(valueForSchema("\nhello\n", undefined)).toBe("hello");
    });
});
