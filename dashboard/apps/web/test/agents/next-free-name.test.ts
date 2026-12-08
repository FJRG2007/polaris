import { describe, expect, it } from "vitest";
import { keyNameBase, nextFreeName } from "@/lib/agents/next-free-name";

describe("nextFreeName", () => {
    it("keeps the base when it is free", () => {
        expect(nextFreeName("OpenAI", new Set())).toBe("OpenAI");
    });

    it("counts up from 2 past taken names, ignoring case", () => {
        expect(nextFreeName("OpenAI", new Set(["openai"]))).toBe("OpenAI-2");
        expect(nextFreeName("OpenAI", new Set(["openai", "openai-2"]))).toBe("OpenAI-3");
    });

    it("fills a gap rather than skipping past it", () => {
        expect(nextFreeName("OpenAI", new Set(["openai", "openai-3"]))).toBe("OpenAI-2");
    });

    it("accepts a separator for names that may hold spaces", () => {
        expect(nextFreeName("OpenAI", new Set(["openai"]), { separator: " " })).toBe("OpenAI 2");
    });

    it("shortens the base so the suffix still fits", () => {
        const long = "a".repeat(20);
        const name = nextFreeName(long, new Set([long]));
        expect(name).toBe(`${"a".repeat(18)}-2`);
        expect(name.length).toBe(20);
    });
});

describe("keyNameBase", () => {
    it("turns a provider name into a valid key name", () => {
        expect(keyNameBase("Open AI")).toBe("Open-AI");
        expect(keyNameBase("  Z.ai (coding)  ")).toBe("Z-ai-coding");
        expect(keyNameBase("An Extremely Long Provider Name")).toHaveLength(20);
    });
});
