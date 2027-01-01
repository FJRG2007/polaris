import { describe, expect, it } from "vitest";
import * as rendered from "@/lib/polar/workbench/rendered";
import { previewView } from "@/lib/polar/workbench/file-kind";

describe("the previews of a file of a checkout", () => {
    it("draws HTML and diagram files as well as Markdown", () => {
        expect(previewView("site/index.html")).toBe("html");
        expect(previewView("docs/flow.mmd")).toBe("mermaid");
    });

    it("keeps the frame off our origin and declares the policy first", () => {
        expect(rendered.HTML_SANDBOX).not.toContain("allow-same-origin");
        const page = rendered.htmlDocument("<script>1</script>");
        expect(page.indexOf("default-src 'none'")).toBeLessThan(page.indexOf("<script>"));
    });

    it("steps through the images of one folder", () => {
        expect(rendered.siblingImages(["a/1.png", "a/b.ts", "a/2.JPG", "c/3.png"], "a/1.png")).toEqual(
            ["a/1.png", "a/2.JPG"]
        );
    });

    it("reads rows cut at another mark", () => {
        expect(rendered.asCommas('a;b,c;"d;e"\n1;2;3\n', ";")).toBe('a,"b,c",d;e\n1,2,3');
        expect(rendered.asCommas("a|\n", "|")).toBe("a,");
    });

    it("cuts Markdown at its diagrams and nowhere else", () => {
        const parts = rendered.markdownParts("a\n```mermaid\ngraph TD\n```\nb");
        expect(parts.map((part) => part.kind)).toEqual(["markdown", "diagram", "markdown"]);
        expect(parts[1]!.source).toBe("graph TD");
        expect(rendered.markdownParts("````md\n```mermaid\nx\n```\n````")).toHaveLength(1);
        expect(rendered.markdownParts("```mermaid\ngraph TD")[0]!.source).toContain("```mermaid");
    });
});
