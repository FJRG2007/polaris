import { describe, expect, it } from "vitest";
import { MAX_CELLS, parseNotebook } from "@/lib/polar/workbench/notebook";

describe("a notebook in a checkout", () => {
    it("reads cells and their outputs", () => {
        const book = parseNotebook(
            JSON.stringify({
                metadata: { language_info: { name: "python" } },
                cells: [
                    { cell_type: "markdown", source: ["# Title\n", "text"] },
                    {
                        cell_type: "code",
                        execution_count: 2,
                        source: "print(1)",
                        outputs: [
                            { output_type: "stream", text: ["1\n"] },
                            { output_type: "display_data", data: { "image/png": "aGk=\n" } },
                            { output_type: "error", traceback: ["\u001b[31mBoom\u001b[0m"] }
                        ]
                    }
                ]
            })
        );
        expect(book?.language).toBe("python");
        expect(book?.cells[0]).toMatchObject({ kind: "markdown", source: "# Title\ntext" });
        expect(book?.cells[1]?.outputs).toEqual([
            { kind: "text", error: false, text: "1\n" },
            { kind: "image", src: "data:image/png;base64,aGk=" },
            { kind: "text", error: true, text: "Boom" }
        ]);
    });

    it("drops an image that is not base64", () => {
        const book = parseNotebook(
            JSON.stringify({
                cells: [
                    {
                        cell_type: "code",
                        outputs: [
                            { output_type: "display_data", data: { "image/png": '"><script>' } }
                        ]
                    }
                ]
            })
        );
        expect(book?.cells[0]?.outputs).toEqual([]);
    });

    it("refuses what is not a notebook and bounds a long one", () => {
        expect(parseNotebook("not json")).toBeNull();
        expect(parseNotebook('{"a":1}')).toBeNull();
        const cells = Array.from({ length: MAX_CELLS + 3 }, () => ({ cell_type: "raw" }));
        expect(parseNotebook(JSON.stringify({ cells }))?.cut).toBe(3);
    });
});
