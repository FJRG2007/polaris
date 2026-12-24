import { describe, expect, it } from "vitest";
import { keyNameBase, nameIsTaken, nextFreeName, signinLabelDefault } from "@/lib/agents/next-free-name";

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

describe("sign-in dialog name", () => {
    it("opens on the next free name for the login's label", () => {
        expect(signinLabelDefault("Claude subscription", new Set())).toBe("Claude-subscription");
        expect(signinLabelDefault("Claude subscription", new Set(["claude-subscription"]))).toBe("Claude-subscriptio-2");
    });

    it("opens empty when the caller has no names to avoid", () => {
        expect(signinLabelDefault("Claude subscription", undefined)).toBe("");
    });

    it("refuses a taken name as it is typed, ignoring case and spaces", () => {
        const taken = new Set(["work"]);
        expect(nameIsTaken(" Work ", taken)).toBe(true);
        expect(nameIsTaken("work-2", taken)).toBe(false);
        expect(nameIsTaken("", taken)).toBe(false);
        expect(nameIsTaken("work", undefined)).toBe(false);
    });
});
