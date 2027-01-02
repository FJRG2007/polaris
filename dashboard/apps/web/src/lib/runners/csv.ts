/** Saving what a screen holds as a spreadsheet, in the browser. */

/** A spreadsheet runs a cell that starts with one of these as a formula. */
export const csvCell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

export function downloadCsv(name: string, rows: ReadonlyArray<readonly string[]>): void {
    const body = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
}
