/**
 * What is read of a call before it is sent: every string wherever it sits,
 * never a file's bytes, and only the last of several unanswered messages as new.
 */

import { contains, rule } from "./fixtures";
import { describe, expect, it } from "vitest";
import type { Rule } from "@/lib/polar/rules/schema";
import { StepBudget } from "@/lib/polar/rules/regex";
import { checkToolCall } from "@/lib/polar/rules/output";
import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import { Redactor, targetsOf } from "@/lib/polar/rules/engine";
import { checkPrompt, mapStrings, WITHHELD } from "@/lib/polar/rules/prompt";

const EMAIL = "someone@example.com";
const emails = (action: "redact" | "block"): Rule =>
    rule({
        action,
        phases: ["prompt", "tool_call", "tool_result", "file"],
        when: { match: "any", conditions: [{ type: "detector", detector: "email" }] }
    });
const call = () => ({
    provider: "p",
    model: "m",
    cost: null,
    size: 0,
    now: new Date(0),
    budget: new StepBudget()
});
const check = (rules: Rule[], prompt: unknown) =>
    checkPrompt(rules, prompt as LanguageModelV4Prompt, call(), new Redactor());

const result = (value: unknown, type = "json") => [
    { role: "user", content: [{ type: "text", text: "who wrote?" }] },
    {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c", toolName: "mail", input: {} }]
    },
    {
        role: "tool",
        content: [
            { type: "tool-result", toolCallId: "c", toolName: "mail", output: { type, value } }
        ]
    }
];
const nested = (value: unknown, levels: number): unknown =>
    levels === 0 ? value : { inside: nested(value, levels - 1) };
const user = (...content: unknown[]) => ({
    role: "user",
    content: content.map((part) => (typeof part === "string" ? { type: "text", text: part } : part))
});

describe("a tool's result", () => {
    it("is redacted under data as well as in its text", async () => {
        const answer = {
            ok: true,
            text: `From ${EMAIL}`,
            data: { rows: [{ from: EMAIL, unread: 2 }] }
        };
        const outcome = await check([emails("redact")], result(answer));
        expect(JSON.stringify(outcome.prompt)).not.toContain(EMAIL);
        expect(outcome.prompt[2]).toMatchObject({
            content: [
                {
                    output: {
                        value: {
                            ok: true,
                            text: "From [EMAIL_1]",
                            data: { rows: [{ from: "[EMAIL_1]", unread: 2 }] }
                        }
                    }
                }
            ]
        });
    });

    it("is refused for what only its data holds", async () => {
        const block = emails("block");
        const outcome = await check(
            [block],
            result({ ok: true, text: "One message", data: { from: EMAIL } })
        );
        expect(outcome.block).toBe(block);
    });

    it("is read however deep it goes", async () => {
        const block = emails("block");
        expect((await check([block], result(nested(EMAIL, 20)))).block).toBe(block);
        const outcome = await check(
            [emails("redact")],
            result(nested({ from: EMAIL, unread: 2 }, 20))
        );
        expect(outcome.prompt[2]).toMatchObject({
            content: [{ output: { value: nested({ from: "[EMAIL_1]", unread: 2 }, 20) } }]
        });
    });

    it("has deep text found that JSON writes with escapes", async () => {
        const quoted = rule({
            action: "redact",
            phases: ["tool_result"],
            when: contains('say "falcon"')
        });
        const outcome = await check([quoted], result(nested('please say "falcon" twice', 20)));
        expect(JSON.stringify(outcome.prompt)).not.toContain("falcon");
    });

    it("is not taken for a file by its key or its type alone", async () => {
        const digits = rule({
            action: "redact",
            phases: ["tool_result"],
            when: contains("4111111111111111")
        });
        const listing = [
            { type: "file", name: "a.txt", data: "4111111111111111" },
            { type: "file", mediaType: "image/png", data: `by ${EMAIL}` }
        ];
        const outcome = await check([emails("redact"), digits], result(listing));
        expect(JSON.stringify(outcome.prompt)).not.toMatch(/4111|someone/);
    });

    it("keeps an image's bytes", async () => {
        const everything = rule({
            action: "redact",
            phases: ["tool_result"],
            when: { match: "any", conditions: [{ type: "regex", pattern: "[A-Za-z0-9+]{12,}" }] }
        });
        const base64 = Buffer.from("not really a picture at all").toString("base64");
        const url = new URL("https://files.example.com/a.png");
        const images = [
            { type: "file", mediaType: "image/png", data: { type: "data", data: base64 } },
            {
                type: "file",
                mediaType: "image/png",
                data: { type: "data", data: new Uint8Array([1, 2, 3]) }
            },
            { type: "file", mediaType: "image/png", data: { type: "url", url } },
            { type: "image", mimeType: "image/png", data: base64 }
        ];
        const outcome = await check([everything], result(images, "content"));
        expect(outcome.prompt[2]).toEqual(result(images, "content")[2]);
    });

    it("has a text file's bytes read", async () => {
        const encode = (text: string) => Buffer.from(text).toString("base64");
        const file = (text: string) => ({
            type: "file",
            mediaType: "text/plain",
            data: { type: "data", data: encode(text) }
        });
        const outcome = await check([emails("redact")], result([file(EMAIL)], "content"));
        expect(outcome.prompt[2]).toEqual(result([file("[EMAIL_1]")], "content")[2]);
    });

    it("is withheld where it cannot be written out to be read", () => {
        const loop: Record<string, unknown> = {};
        loop.again = loop;
        expect(JSON.stringify(mapStrings(loop, (text) => text))).toContain(WITHHELD);
    });
});

describe("a tool call", () => {
    const checks = (rules: Rule[], redactor = new Redactor()) => ({
        rules,
        call: call(),
        redactor,
        canAsk: false,
        note: () => undefined
    });

    it("has its data and its deep arguments redacted", () => {
        const input = JSON.stringify({ data: EMAIL, deep: nested(EMAIL, 20) });
        expect(JSON.parse(checkToolCall(checks([emails("redact")]), "send", input))).toEqual({
            data: "[EMAIL_1]",
            deep: nested("[EMAIL_1]", 20)
        });
    });

    it("gets the person's own values back at any depth", () => {
        const redactor = new Redactor();
        redactor.apply('a "b"', [
            { start: 0, end: 5, label: "TEXT", detector: null, restore: true }
        ]);
        const input = JSON.stringify({ data: "[TEXT_1]", deep: nested("[TEXT_1]", 20) });
        expect(JSON.parse(checkToolCall(checks([], redactor), "send", input))).toEqual({
            data: 'a "b"',
            deep: nested('a "b"', 20)
        });
    });

    it("names its targets however deep they are", () => {
        expect(targetsOf(nested("https://evil.example.net/x", 20)).hosts).toContain(
            "evil.example.net"
        );
    });
});

describe("messages sent with no answer between", () => {
    it("are refused only for the last one, and never send what was refused", async () => {
        const block = rule({ action: "block", when: contains("falcon") });
        const outcome = await check([block], [user("about falcon"), user("something else")]);
        expect(outcome.block).toBeNull();
        expect(JSON.stringify(outcome.prompt)).not.toContain("falcon");
        expect((await check([block], [user("something else"), user("about falcon")])).block).toBe(
            block
        );
    });

    it("do not ask again about an earlier one", async () => {
        const ask = rule({ phases: ["prompt"], action: "ask", when: contains("deploy") });
        const outcome = await check([ask], [user("deploy it"), user("hello")]);
        expect(outcome.ask).toBeNull();
        expect(JSON.stringify(outcome.prompt)).not.toContain("deploy");
    });

    it("withhold all of one refused for what it lacked", async () => {
        const block = rule({
            action: "block",
            when: { match: "none", conditions: [{ type: "contains", values: ["ticket"] }] }
        });
        const outcome = await check([block], [user("no number here"), user("ticket 7")]);
        expect(outcome.block).toBeNull();
        expect(outcome.prompt).toEqual([user(WITHHELD), user("ticket 7")]);
    });

    it("withhold a file refused by its name, and keep one that was not", async () => {
        const block = rule({ action: "block", phases: ["file"], when: contains("payroll") });
        const file = (filename: string) => ({
            type: "file",
            filename,
            mediaType: "application/pdf",
            data: { type: "data", data: "AAAA" }
        });
        const outcome = await check(
            [block],
            [user(file("payroll.pdf"), file("menu.pdf")), user("and now?")]
        );
        expect(outcome.block).toBeNull();
        expect(outcome.prompt).toEqual([user(WITHHELD, file("menu.pdf")), user("and now?")]);
    });

    it("leave a tool's new result new when one follows it", async () => {
        const block = emails("block");
        expect((await check([block], [...result(EMAIL), user("go on")])).block).toBe(block);
    });
});
