/**
 * Reading a pasted `.env` into keys and writing keys back out: quotes,
 * comments, `export`, CRLF and escapes; a variable matched to its provider
 * by the catalog's variable, an alias or a prefix; Cloudflare's two lines
 * folded into one key; duplicates flagged; the three export formats, with a
 * CSV a spreadsheet will not execute.
 */

import { describe, expect, it } from "vitest";
import {
    IMPORT_KEYS_MOST,
    IMPORT_TEXT_MOST,
    csvCell,
    envNames,
    envValue,
    exportFile,
    exportText,
    importCandidates,
    importName,
    parseEnv,
    providerForVariable,
    repeatedInPaste
} from "@/lib/agents/key-transfer";

const PROVIDERS = [
    { slug: "groq", envVar: "GROQ_API_KEY" },
    { slug: "openrouter", envVar: "OPENROUTER_API_KEY" },
    { slug: "openai", envVar: "OPENAI_API_KEY" },
    { slug: "google-ai", envVar: "GEMINI_API_KEY" },
    { slug: "huggingface", envVar: "HF_TOKEN_X" },
    { slug: "mistral", envVar: "MISTRAL_API_KEY" },
    { slug: "cloudflare-workers-ai", envVar: "CLOUDFLARE_WORKERS_AI_KEY" }
];

describe("reading a .env", () => {
    it("reads export lines, quotes, comments and CRLF", () => {
        const text = [
            "# keys for the gateway",
            "export GROQ_API_KEY=gsk_plain123456 # the work one",
            'OPENROUTER_API_KEY="sk-or-v1-quoted # not a comment"',
            "OPENAI_API_KEY='sk-single \\n literal'",
            "",
            "   MISTRAL_API_KEY = spaced-value-123   ",
            'ESCAPED="a\\"b\\\\c\\nd"',
            "EMPTY=",
            "not a variable",
            "1BAD=x",
            'UNCLOSED="abc'
        ].join("\r\n");
        const parsed = parseEnv(text);
        expect(parsed.entries).toEqual([
            { line: 2, name: "GROQ_API_KEY", value: "gsk_plain123456" },
            { line: 3, name: "OPENROUTER_API_KEY", value: "sk-or-v1-quoted # not a comment" },
            { line: 4, name: "OPENAI_API_KEY", value: "sk-single \\n literal" },
            { line: 6, name: "MISTRAL_API_KEY", value: "spaced-value-123" },
            { line: 7, name: "ESCAPED", value: 'a"b\\c\nd' }
        ]);
        expect(parsed.skipped).toEqual([9, 10, 11]);
        expect(parsed.truncated).toBe(false);
    });

    it("keeps a # inside an unquoted value, and drops a byte-order mark", () => {
        expect(parseEnv("﻿KEY=abc#def").entries).toEqual([{ line: 1, name: "KEY", value: "abc#def" }]);
    });

    it("cuts a paste past the limit and says so", () => {
        const parsed = parseEnv(`A=1\n${"#".repeat(IMPORT_TEXT_MOST + 10)}`);
        expect(parsed.truncated).toBe(true);
        expect(parsed.entries).toHaveLength(1);
    });
});

describe("matching a variable to a provider", () => {
    it("by the catalog's variable, case aside", () => {
        expect(providerForVariable("GROQ_API_KEY", PROVIDERS)).toBe("groq");
        expect(providerForVariable("groq_api_key", PROVIDERS)).toBe("groq");
    });

    it("by the spellings other tools use", () => {
        expect(providerForVariable("GOOGLE_API_KEY", PROVIDERS)).toBe("google-ai");
        expect(providerForVariable("HF_TOKEN", PROVIDERS)).toBe("huggingface");
        // An alias for a provider this deployment does not list is no match.
        expect(providerForVariable("ZAI_API_KEY", PROVIDERS)).toBeNull();
    });

    it("by a second key of the same variable, or the provider's prefix", () => {
        expect(providerForVariable("GROQ_API_KEY_2", PROVIDERS)).toBe("groq");
        expect(providerForVariable("MISTRAL_KEY_BACKUP", PROVIDERS)).toBe("mistral");
        expect(providerForVariable("OPENROUTER_TOKEN", PROVIDERS)).toBe("openrouter");
    });

    it("not for a variable that is no credential", () => {
        expect(providerForVariable("OPENAI_ORG_ID", PROVIDERS)).toBeNull();
        expect(providerForVariable("DATABASE_URL", PROVIDERS)).toBeNull();
    });
});

describe("the keys a paste holds", () => {
    it("folds a Cloudflare account and token into one Workers AI key", () => {
        const parsed = parseEnv("CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef\nCLOUDFLARE_API_TOKEN=tok_secret_1");
        const [only, ...rest] = importCandidates(parsed, PROVIDERS);
        expect(rest).toEqual([]);
        expect(only).toMatchObject({
            provider: "cloudflare-workers-ai",
            secret: "0123456789abcdef0123456789abcdef:tok_secret_1",
            variable: "CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN"
        });
    });

    it("flags a key given twice for the same provider", () => {
        const parsed = parseEnv("GROQ_API_KEY=gsk_same_value\nGROQ_API_KEY_2=gsk_same_value\nGROQ_API_KEY_3=gsk_other_value");
        const candidates = importCandidates(parsed, PROVIDERS);
        expect([...repeatedInPaste(candidates)]).toEqual([1]);
    });

    it("holds at most the import limit", () => {
        const text = Array.from({ length: IMPORT_KEYS_MOST + 20 }, (_, i) => `GROQ_API_KEY_${i}=gsk_${i}_abcdefgh`).join("\n");
        expect(importCandidates(parseEnv(text), PROVIDERS)).toHaveLength(IMPORT_KEYS_MOST);
    });

    it("names imported keys within the store's rule, never twice", () => {
        const taken = new Set(["groq"]);
        expect(importName("groq", taken)).toBe("groq-2");
        expect(importName("groq", taken)).toBe("groq-3");
        expect(importName("cloudflare-workers-ai", new Set())).toBe("cloudflare-wor");
        expect(importName("ai", new Set())).toBe("ai-key");
        for (const name of [...taken]) expect(name).toMatch(/^[a-z0-9][a-z0-9_-]{2,19}$/);
    });
});

describe("exporting", () => {
    const rows = [
        { name: "work", provider: "groq", envVar: "GROQ_API_KEY", hint: "gsk_...12345", secret: "gsk_secret value", limits: { requestsPerDay: 10 } },
        { name: "=cmd", provider: "groq", envVar: "GROQ_API_KEY", hint: "gsk_...99999", secret: "=HYPERLINK(1)", limits: {} }
    ];

    it("writes JSON with the keys only when asked", () => {
        const plain = JSON.parse(exportText(rows, "json", false));
        expect(plain.keys[0]).toEqual({ name: "work", provider: "groq", hint: "gsk_...12345", limits: { requestsPerDay: 10 } });
        expect(JSON.stringify(plain)).not.toContain("gsk_secret");
        const full = JSON.parse(exportText(rows, "json", true));
        expect(full.keys[0].key).toBe("gsk_secret value");
    });

    it("writes a .env that reads back to the same keys", () => {
        const text = exportText(rows, "env", true);
        expect(envNames(rows)).toEqual(["GROQ_API_KEY", "GROQ_API_KEY_2"]);
        const back = parseEnv(text).entries.map((entry) => [entry.name, entry.value]);
        expect(back).toEqual([
            ["GROQ_API_KEY", "gsk_secret value"],
            ["GROQ_API_KEY_2", "=HYPERLINK(1)"]
        ]);
        expect(exportText(rows, "env", false)).not.toContain("gsk_secret");
        expect(parseEnv(exportText(rows, "env", false)).entries).toEqual([]);
    });

    it("writes a CSV a spreadsheet will not run", () => {
        const text = exportText(rows, "csv", true);
        expect(text.split("\r\n")[0]).toBe("name,provider,key,limits");
        expect(text).toContain("'=cmd");
        expect(text).toContain("'=HYPERLINK(1)");
        expect(csvCell('a,"b"')).toBe('"a,""b"""');
        expect(csvCell("+1")).toBe("'+1");
        expect(csvCell("@x")).toBe("'@x");
        expect(exportText(rows, "csv", false)).not.toContain("gsk_secret");
    });

    it("quotes a .env value only when it has to", () => {
        expect(envValue("sk-abc_123.x:y/z+=@,")).toBe("sk-abc_123.x:y/z+=@,");
        expect(envValue('a b"c')).toBe('"a b\\"c"');
        expect(envValue("#x")).toBe('"#x"');
    });

    it("names the file by format and day", () => {
        const day = new Date("2026-11-30T10:00:00Z");
        expect(exportFile("json", day)).toEqual({ name: "polaris-keys-2026-11-30.json", type: "application/json" });
        expect(exportFile("env", day).name).toBe("polaris-keys-2026-11-30.env");
        expect(exportFile("csv", day).type).toBe("text/csv");
    });
});
