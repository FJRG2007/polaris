/**
 * The breakdown table's rows: sorted, and written out as CSV.
 *
 * Client-safe.
 */

export interface UsageTableRow {
    readonly id: string;
    readonly name: string;
    readonly answers: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
}

export type UsageSortKey = "name" | "answers" | "inputTokens" | "outputTokens" | "costUsd";

export function sortRows<R extends UsageTableRow>(
    rows: readonly R[],
    key: UsageSortKey,
    ascending: boolean
): R[] {
    const way = ascending ? 1 : -1;
    return [...rows].sort((a, b) =>
        key === "name"
            ? way * a.name.localeCompare(b.name)
            : way * (a[key] - b[key]) || a.name.localeCompare(b.name)
    );
}

/** One CSV field. A name starting like a formula is quoted as text so a
 *  spreadsheet never runs it. */
function field(value: string | number): string {
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: readonly UsageTableRow[]): string {
    return [
        header,
        ...rows.map((row) => [
            row.name,
            row.answers,
            row.inputTokens,
            row.outputTokens,
            row.costUsd
        ])
    ]
        .map((line) => line.map(field).join(","))
        .join("\r\n");
}
