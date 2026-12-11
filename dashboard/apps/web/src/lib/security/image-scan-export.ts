/**
 * Image scan results as files to send someone: Markdown to paste, JSON and
 * CSV to download. Built in the browser from findings the page already read,
 * with the filters the reader set, so what leaves the page is what it shows.
 * Pure: the words come in as labels, the time as an argument.
 */

import { csvCell } from "@/lib/access/grant-use-csv";
import type { Counted, ImageFindingRow, ImageScanView } from "@/lib/security/image-findings";
import { arrangeFindings, SEVERITY_ORDER, splitPackage, type FindingFilters } from "@polaris/ui";

export const COUNTED = ["critical", "high", "medium", "low"] as const satisfies readonly Counted[];

export interface ExportedImage {
    readonly ref: string;
    readonly server: string | null;
    readonly users: readonly string[];
    readonly scan: ImageScanView;
    /** Null when the scan has not finished or its findings could not be read. */
    readonly findings: readonly ImageFindingRow[] | null;
}

/** Every word the Markdown carries, in the reader's language. */
export interface ExportLabels {
    readonly title: string;
    readonly exportedAt: (when: string) => string;
    readonly filters: (list: string) => string;
    readonly noFilters: string;
    readonly fixedOnly: string;
    readonly severityName: (severity: string) => string;
    readonly onServer: (server: string) => string;
    readonly vulnerability: string;
    readonly severity: string;
    readonly package: string;
    readonly installed: string;
    readonly fix: string;
    readonly noFix: string;
    readonly clean: string;
    readonly noMatch: string;
    readonly unavailable: string;
}

export const NO_FILTERS: FindingFilters = { severities: [], fixedOnly: false };

/** Whether any filter narrows the findings. Pure. */
export function filtering(filters: FindingFilters): boolean {
    return filters.fixedOnly || filters.severities.length > 0;
}

/** The severities a filter keeps, most severe first, so the header reads the
 *  same whatever order they were clicked in. Pure. */
function keptSeverities(filters: FindingFilters): string[] {
    const order: readonly string[] = SEVERITY_ORDER;
    return [...filters.severities].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** The filters as one line of the reader's words. Pure. */
export function describeFilters(filters: FindingFilters, labels: ExportLabels): string {
    if (!filtering(filters)) return labels.noFilters;
    const parts = [
        ...(filters.fixedOnly ? [labels.fixedOnly] : []),
        ...keptSeverities(filters).map(labels.severityName)
    ];
    return labels.filters(parts.join(", "));
}

export interface ExportedFinding {
    readonly vulnerability: string;
    readonly severity: string;
    readonly package: string;
    readonly installed: string;
    readonly fixedIn: string | null;
    readonly url: string | null;
}

/** An image's findings as exported: filtered, most severe first. Null when
 *  there are none to read. Pure. */
export function exportedFindings(
    image: ExportedImage,
    filters: FindingFilters
): ExportedFinding[] | null {
    if (!image.findings) return null;
    const rows = arrangeFindings(image.findings, {
        severities: new Set(filters.severities),
        fixedOnly: filters.fixedOnly,
        sort: "severity",
        descending: false
    });
    return rows.map((row) => {
        const pkg = splitPackage(row.location);
        return {
            vulnerability: row.title,
            severity: row.severity,
            package: pkg.name,
            installed: pkg.version,
            fixedIn: row.fixedIn,
            url: row.url
        };
    });
}

/** A Markdown table cell: one line, its pipes escaped. Pure. */
function mdCell(value: string): string {
    return value.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

/** A reference inside a code span, whatever backticks it holds. Pure. */
function mdCode(value: string): string {
    const clean = value.replace(/\s+/g, " ");
    const fence = clean.includes("`") ? "``" : "`";
    return `${fence}${fence === "``" ? ` ${clean} ` : clean}${fence}`;
}

/** The counts of a finished scan, e.g. "Critical 1, High 2, Medium 0, Low 0". Pure. */
function countsLine(scan: ImageScanView, labels: ExportLabels): string {
    return COUNTED.map(
        (severity) => `${labels.severityName(severity)} ${scan.counts[severity]}`
    ).join(", ");
}

/** The images as Markdown: a heading with the time and the filters, then per
 *  image its counts and a compact table. Pure. */
export function scanMarkdown(
    images: readonly ExportedImage[],
    filters: FindingFilters,
    labels: ExportLabels,
    exportedAt: Date
): string {
    const lines = [
        `# ${labels.title}`,
        "",
        `${labels.exportedAt(exportedAt.toISOString())} ${describeFilters(filters, labels)}`
    ];
    for (const image of images) {
        const where = image.server ? ` (${mdCell(labels.onServer(image.server))})` : "";
        lines.push("", `## ${mdCode(image.ref)}${where}`, "");
        const rows = image.scan.state === "done" ? exportedFindings(image, filters) : null;
        if (!rows) {
            lines.push(labels.unavailable);
            continue;
        }
        lines.push(countsLine(image.scan, labels));
        if (image.findings && image.findings.length === 0) {
            lines.push("", labels.clean);
            continue;
        }
        if (rows.length === 0) {
            lines.push("", labels.noMatch);
            continue;
        }
        lines.push(
            "",
            `| ${[labels.vulnerability, labels.severity, labels.package, labels.installed, labels.fix].map(mdCell).join(" | ")} |`,
            "|---|---|---|---|---|",
            ...rows.map(
                (row) =>
                    `| ${[
                        row.vulnerability,
                        labels.severityName(row.severity),
                        row.package,
                        row.installed,
                        row.fixedIn ?? labels.noFix
                    ]
                        .map(mdCell)
                        .join(" | ")} |`
            )
        );
    }
    return `${lines.join("\n")}\n`;
}

/** The images as JSON: when, which filters, and per image its counts and the
 *  findings the filters keep (null where there are none to read). Pure. */
export function scanJson(
    images: readonly ExportedImage[],
    filters: FindingFilters,
    exportedAt: Date
): string {
    const body = {
        exportedAt: exportedAt.toISOString(),
        filters: { fixedOnly: filters.fixedOnly, severities: keptSeverities(filters) },
        images: images.map((image) => ({
            image: image.ref,
            server: image.server,
            usedBy: image.users,
            state: image.scan.state,
            scannedAt: image.scan.finishedAt ?? image.scan.createdAt,
            counts: { ...image.scan.counts, total: image.scan.total },
            findings: image.scan.state === "done" ? exportedFindings(image, filters) : null
        }))
    };
    return `${JSON.stringify(body, null, 2)}\n`;
}

export const CSV_COLUMNS = [
    "image",
    "server",
    "vulnerability",
    "severity",
    "package",
    "installed",
    "fixed_in",
    "url"
] as const;

/** The findings the filters keep as CSV, one row each, every cell safe to
 *  open in a spreadsheet. The filters are in the file name. Pure. */
export function scanCsv(images: readonly ExportedImage[], filters: FindingFilters): string {
    const line = (cells: readonly string[]) => `${cells.map(csvCell).join(",")}\n`;
    let out = line(CSV_COLUMNS);
    for (const image of images) {
        if (image.scan.state !== "done") continue;
        for (const row of exportedFindings(image, filters) ?? []) {
            out += line([
                image.ref,
                image.server ?? "",
                row.vulnerability,
                row.severity,
                row.package,
                row.installed,
                row.fixedIn ?? "",
                row.url ?? ""
            ]);
        }
    }
    return out;
}

/** A file name that says what is in it: the image (or "all"), the day, and
 *  the filters. Pure. */
export function exportFileName(
    scope: string | null,
    filters: FindingFilters,
    exportedAt: Date,
    extension: "json" | "csv"
): string {
    const slug = (value: string) =>
        value
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 80);
    const parts = [
        "security-scans",
        scope ? slug(scope) || "image" : "all",
        exportedAt.toISOString().slice(0, 10),
        ...(filters.fixedOnly ? ["has-fix"] : []),
        ...keptSeverities(filters)
    ];
    return `${parts.join("-")}.${extension}`;
}
