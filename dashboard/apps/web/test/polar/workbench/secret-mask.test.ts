import { describe, expect, it } from "vitest";
import { scrubOutput } from "@/lib/polar/live/shape";
import { maskEntries, maskHunks, maskTodos } from "@/lib/polar/secret-mask";

const entry = {
    id: "1",
    at: "2027-01-01T00:00:00.000Z",
    type: "tool" as const,
    role: "command",
    text: "Bash",
    detail: "",
    step: { name: "Bash", kind: "command" as const, input: "API_KEY=abc123 ./run", output: "ok", state: "done" as const, ms: 1 }
};

describe("what a Code session shows", () => {
    it("masks a tool's input and leaves the original alone", () => {
        const masked = maskEntries([entry]);
        expect(masked[0]!.step!.input).toBe("API_KEY=[redacted] ./run");
        expect(entry.step.input).toBe("API_KEY=abc123 ./run");
    });

    it("answers the same list when nothing needs masking", () => {
        const plain = [{ ...entry, step: { ...entry.step, input: "ls" } }];
        expect(maskEntries(plain)).toBe(plain);
        const todos = [{ text: "Write the test", status: "pending" as const }];
        expect(maskTodos(todos)).toBe(todos);
    });

    it("masks a hunk's lines without renumbering it", () => {
        const hunks = [{ index: 3, oldStart: 1, removed: [], added: ["TOKEN=xyz"], before: [], after: [] }];
        const masked = maskHunks(hunks);
        expect(masked[0]).toMatchObject({ index: 3, added: ["TOKEN=[redacted]"] });
    });

    it("masks secrets however they are written", () => {
        for (const [raw, shown] of [
            ["GITHUB_TOKEN='abc def' run", "GITHUB_TOKEN=[redacted] run"],
            ['{ "apiKey": "abcdef123" }', '{ "apiKey": "[redacted]" }'],
            ["clientSecret: 'hunter2hunter2'", "clientSecret: '[redacted]'"],
            ["postgres://app:hunter2@db.example.test/app", "postgres://app:[redacted]@db.example.test/app"],
            ["mysql --password=hunter2 app", "mysql --password=[redacted] app"],
            ["GET /hook?a=1&token=abc", "GET /hook?a=1&token=[redacted]"],
            ["aws_secret_access_key = EXAMPLEKEY1234567", "aws_secret_access_key = [redacted]"],
            ["-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nend", "[redacted]\nend"]
        ] as const)
            expect(scrubOutput(raw)).toBe(shown);
    });

    it("leaves code, addresses and settings that are no secret readable", () => {
        for (const text of [
            "const token = await readToken(session);",
            "git log --author=ada@example.test",
            "key = items[0].identifier()",
            "MAX_TOKENS=4096 KEYBOARD=es",
            "API_KEY=$API_KEY ./run",
            'const key = "id";',
            "the token authenticationMiddleware reads"
        ])
            expect(scrubOutput(text)).toBe(text);
    });
});
