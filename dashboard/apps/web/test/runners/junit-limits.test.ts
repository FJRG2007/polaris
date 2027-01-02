/** A test report is somebody else's file: what is read of it, and what is refused. */

import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { LIMITS, parseJunit, readReports, TooLarge } from "@/lib/runners/junit";

const zip = async (files: Record<string, string>) => {
    const archive = new JSZip();
    for (const [name, content] of Object.entries(files)) archive.file(name, content);
    return archive.generateAsync({ type: "uint8array", compression: "DEFLATE" });
};

const report = `<?xml version="1.0"?><testsuites><testsuite name="maths">
    <testcase name="adds" classname="sum" time="0.25"/>
    <testcase name="divides" time="2"><failure message="expected &lt;1&gt;">trace</failure></testcase>
    <testcase name="later"><skipped/></testcase>
</testsuite></testsuites>`;

describe("reading test reports", () => {
    it("reads outcomes, times and messages", async () => {
        const cases = await readReports(await zip({ "junit.xml": report, "notes.txt": "x" }));
        expect(cases.map((entry) => [entry.suite, entry.name, entry.outcome, entry.durationMs])).toEqual([
            ["sum", "adds", "passed", 250],
            ["maths", "divides", "failed", 2000],
            ["maths", "later", "skipped", 0]
        ]);
        expect(cases[1]?.message).toBe("expected <1>\ntrace");
    });

    it("refuses a document that declares entities", () => {
        const hostile = `<!DOCTYPE t [<!ENTITY x SYSTEM "file:///etc/passwd">]>
            <testsuite name="s"><testcase name="&x;"/></testsuite>`;
        expect(parseJunit(hostile)).toEqual([]);
    });

    it("ignores XML that is not a report and text that is not XML", () => {
        expect(parseJunit("<project><name/></project>")).toEqual([]);
        expect(parseJunit("<testsuite")).toEqual([]);
    });

    it("keeps only text the database takes", () => {
        const [one] = parseJunit(`<testsuite name="s"><testcase name="a\0${"x".repeat(298)}\u{1F600}"/></testsuite>`);
        expect(one?.name).toBe(`a${"x".repeat(298)}`);
    });

    it("keeps no more than the case limit", () => {
        const many = `<testsuite name="s">${'<testcase name="a"/>'.repeat(LIMITS.cases + 10)}</testsuite>`;
        expect(parseJunit(many)).toHaveLength(LIMITS.cases);
    });

    it("gives up on an entry that unpacks past the limit", async () => {
        const bomb = await zip({ "junit.xml": " ".repeat(LIMITS.fileBytes + 1) });
        expect(bomb.length).toBeLessThan(100_000);
        await expect(readReports(bomb)).rejects.toBeInstanceOf(TooLarge);
    });

    it("gives up on too many report files", async () => {
        const files = Object.fromEntries(
            Array.from({ length: LIMITS.files + 1 }, (_, index) => [`${index}.xml`, "<testsuite/>"])
        );
        await expect(readReports(await zip(files))).rejects.toBeInstanceOf(TooLarge);
    });
});
