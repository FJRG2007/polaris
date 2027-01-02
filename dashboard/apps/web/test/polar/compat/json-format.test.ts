import { describe, expect, it } from "vitest";
import { chatRequestSchema } from "@/lib/polar/compat/openai-request";
import { responsesRequestSchema } from "@/lib/polar/compat/responses-request";
import { withChatFormat, withResponsesFormat } from "@/lib/polar/compat/json-format";

const schema = { type: "object", properties: { total: { type: "number" } } };
const user = [{ role: "user" as const, content: "Sum" }];

describe("a JSON answer asked for on the wire", () => {
    it("tells the model the schema of a chat completion, first", () => {
        const body = chatRequestSchema.parse({
            model: "auto",
            messages: user,
            response_format: { type: "json_schema", json_schema: { name: "sum", strict: true, schema } }
        });
        const [first, second] = withChatFormat(body.response_format, [...user]);
        expect(first!.role).toBe("system");
        expect(first!.content).toContain(JSON.stringify(schema));
        expect(second).toEqual(user[0]);
    });

    it("does the same for a response, and nothing for plain text", () => {
        const body = responsesRequestSchema.parse({
            model: "auto",
            input: "Sum",
            text: { format: { type: "json_schema", name: "sum", schema } }
        });
        expect(withResponsesFormat(body.text, [...user])[0]!.content).toContain("total");
        expect(withChatFormat({ type: "text" }, [...user])).toEqual(user);
        expect(withChatFormat(null, [...user])).toEqual(user);
        expect(withChatFormat({ type: "json_object" }, [...user])).toHaveLength(2);
        // Other fields of `text` (verbosity) still pass.
        expect(responsesRequestSchema.safeParse({ input: "x", text: { verbosity: "low" } }).success).toBe(true);
    });

    it("refuses a schema that is not one", () => {
        const asked = { model: "auto", messages: user, response_format: { type: "json_schema" } };
        expect(chatRequestSchema.safeParse(asked).success).toBe(false);
    });
});
