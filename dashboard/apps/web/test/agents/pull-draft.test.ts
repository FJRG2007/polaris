import { describe, expect, it } from "vitest";
import { withTemplate } from "@/lib/agents/pull-draft";

describe("withTemplate", () => {
    it("puts the template on top of the session's words", () => {
        expect(withTemplate("## What\n", "Opened from Polaris")).toBe("## What\n\nOpened from Polaris");
    });
    it("leaves the words alone when there is no template", () => {
        expect(withTemplate("", "Opened from Polaris")).toBe("Opened from Polaris");
    });
});
