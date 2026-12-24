/**
 * Image scan results as the files the owner sends: Markdown, JSON and CSV,
 * each keeping only what the filters keep and saying which filters those
 * were. Images and findings below are fixture data.
 */

import { describe, expect, it } from "vitest";
import type { ImageFindingRow, ImageScanView } from "@/lib/security/image-findings";
import {
    CSV_COLUMNS,
    describeFilters,
    exportFileName,
    NO_FILTERS,
    scanCsv,
    scanJson,
    scanMarkdown,
    type ExportedImage,
    type ExportLabels
} from "@/lib/security/image-scan-export";

const AT = new Date("2026-01-02T03:04:05.000Z");

const labels: ExportLabels = {
    title: "Security scans",
    exportedAt: (when) => `Exported ${when}.`,
    filters: (list) => `Filters: ${list}.`,
    noFilters: "No filters.",
    fixedOnly: "Has a fix",
    severityName: (severity) => severity.charAt(0).toUpperCase() + severity.slice(1),
    onServer: (server) => `On ${server}`,
    vulnerability: "Vulnerability",
    severity: "Severity",
    package: "Package",
    installed: "Installed",
    fix: "Fixed in",
    noFix: "No fix yet",
    clean: "No known vulnerabilities",
    noMatch: "No findings match these filters.",
    unavailable: "No findings."
};

const scan = (over: Partial<ImageScanView> = {}): ImageScanView => ({
    id: "scan-1",
    state: "done",
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:05:00.000Z",
    counts: { critical: 1, high: 1, medium: 1, low: 0 },
    total: 3,
    ...over
});

const finding = (over: Partial<ImageFindingRow>): ImageFindingRow => ({
    id: "f",
    severity: "high",
    title: "CVE-0000-0001",
    location: "example-lib 1.0.0",
    fixedIn: null,
    url: null,
    layer: null,
    ...over
});

const FINDINGS = [
    finding({
        id: "a",
        severity: "medium",
        title: "CVE-0000-0003",
        location: "pkg-c 3.0",
        fixedIn: null
    }),
    finding({
        id: "b",
        severity: "critical",
        title: "CVE-0000-0001",
        location: "pkg-a 1.0",
        fixedIn: "1.1"
    }),
    finding({
        id: "c",
        severity: "high",
        title: "GHSA-xxxx|pipe",
        location: "pkg-b 2.0",
        fixedIn: "2.1",
        url: "https://example.test/adv"
    })
];

const image = (over: Partial<ExportedImage> = {}): ExportedImage => ({
    ref: "registry.example.test/fixture/web:latest",
    server: null,
    users: ["web"],
    scan: scan(),
    findings: FINDINGS,
    ...over
});

describe("describeFilters", () => {
    it("says when nothing is filtered", () => {
        expect(describeFilters(NO_FILTERS, labels)).toBe("No filters.");
    });

    it("lists the fix switch and the severities, most severe first", () => {
        expect(
            describeFilters({ fixedOnly: true, severities: ["medium", "critical"] }, labels)
        ).toBe("Filters: Has a fix, Critical, Medium.");
    });
});

describe("scanMarkdown", () => {
    it("states time and filters, then per image its counts and a compact table", () => {
        const md = scanMarkdown([image()], NO_FILTERS, labels, AT);
        expect(md).toBe(
            [
                "# Security scans",
                "",
                "Exported 2026-01-02T03:04:05.000Z. No filters.",
                "",
                "## `registry.example.test/fixture/web:latest`",
                "",
                "Critical 1, High 1, Medium 1, Low 0",
                "",
                "| Vulnerability | Severity | Package | Installed | Fixed in |",
                "|---|---|---|---|---|",
                "| CVE-0000-0001 | Critical | pkg-a | 1.0 | 1.1 |",
                "| GHSA-xxxx\\|pipe | High | pkg-b | 2.0 | 2.1 |",
                "| CVE-0000-0003 | Medium | pkg-c | 3.0 | No fix yet |",
                ""
            ].join("\n")
        );
    });

    it("keeps only what the filters keep and says so", () => {
        const md = scanMarkdown([image()], { fixedOnly: true, severities: [] }, labels, AT);
        expect(md).toContain("Filters: Has a fix.");
        expect(md).toContain("| CVE-0000-0001 |");
        expect(md).not.toContain("CVE-0000-0003");
    });

    it("marks a clean image, an image the filters empty, and one with nothing to read", () => {
        const md = scanMarkdown(
            [
                image({
                    ref: "clean:1",
                    findings: [],
                    scan: scan({ counts: { critical: 0, high: 0, medium: 0, low: 0 }, total: 0 })
                }),
                image({ ref: "filtered:1", findings: [finding({ severity: "low" })] }),
                image({ ref: "unread:1", server: "edge-1", findings: null }),
                image({ ref: "queued:1", scan: scan({ state: "queued" }), findings: null })
            ],
            { fixedOnly: false, severities: ["critical"] },
            labels,
            AT
        );
        expect(md).toContain(
            "## `clean:1`\n\nCritical 0, High 0, Medium 0, Low 0\n\nNo known vulnerabilities"
        );
        expect(md).toContain(
            "## `filtered:1`\n\nCritical 1, High 1, Medium 1, Low 0\n\nNo findings match these filters."
        );
        expect(md).toContain("## `unread:1` (On edge-1)\n\nNo findings.");
        expect(md).toContain("## `queued:1`\n\nNo findings.");
    });
});

describe("scanJson", () => {
    it("carries the time, the filters and per image the counts and kept findings", () => {
        const body = JSON.parse(
            scanJson([image()], { fixedOnly: true, severities: ["high", "critical"] }, AT)
        );
        expect(body.exportedAt).toBe("2026-01-02T03:04:05.000Z");
        expect(body.filters).toEqual({ fixedOnly: true, severities: ["critical", "high"] });
        expect(body.images[0]).toMatchObject({
            image: "registry.example.test/fixture/web:latest",
            server: null,
            usedBy: ["web"],
            state: "done",
            scannedAt: "2026-01-01T00:05:00.000Z",
            counts: { critical: 1, high: 1, medium: 1, low: 0, total: 3 }
        });
        expect(body.images[0].findings).toEqual([
            {
                vulnerability: "CVE-0000-0001",
                severity: "critical",
                package: "pkg-a",
                installed: "1.0",
                fixedIn: "1.1",
                url: null
            },
            {
                vulnerability: "GHSA-xxxx|pipe",
                severity: "high",
                package: "pkg-b",
                installed: "2.0",
                fixedIn: "2.1",
                url: "https://example.test/adv"
            }
        ]);
    });

    it("gives null findings for a scan that has not finished", () => {
        const body = JSON.parse(
            scanJson([image({ scan: scan({ state: "running" }) })], NO_FILTERS, AT)
        );
        expect(body.images[0].findings).toBeNull();
    });
});

describe("scanCsv", () => {
    it("writes one row per kept finding with every cell quoted", () => {
        const csv = scanCsv([image({ server: "edge-1" })], { fixedOnly: true, severities: [] });
        const lines = csv.trimEnd().split("\n");
        expect(lines[0]).toBe(CSV_COLUMNS.map((column) => `"${column}"`).join(","));
        expect(lines).toHaveLength(3);
        expect(lines[1]).toBe(
            '"registry.example.test/fixture/web:latest","edge-1","CVE-0000-0001","critical","pkg-a","1.0","1.1",""'
        );
    });

    it("defuses a cell a spreadsheet would run", () => {
        const csv = scanCsv(
            [image({ findings: [finding({ title: "=HYPERLINK(1)" })] })],
            NO_FILTERS
        );
        expect(csv).toContain(`"'=HYPERLINK(1)"`);
    });
});

describe("exportFileName", () => {
    it("names the image, the day and the filters", () => {
        expect(
            exportFileName(
                "registry.example.test/fixture/web:latest",
                { fixedOnly: true, severities: ["high"] },
                AT,
                "csv"
            )
        ).toBe(
            "security-scans-registry-example-test-fixture-web-latest-2026-01-02-has-fix-high.csv"
        );
        expect(exportFileName(null, NO_FILTERS, AT, "json")).toBe(
            "security-scans-all-2026-01-02.json"
        );
    });
});
