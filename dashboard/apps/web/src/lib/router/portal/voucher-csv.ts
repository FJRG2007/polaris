/** The chosen codes as a CSV a spreadsheet opens safely. Pure. */

import { formatCode } from "./schema";
import type { VoucherView } from "./service";
import { csvCell } from "@/lib/access/grant-use-csv";

export function vouchersCsv(
    headings: readonly string[],
    rows: readonly VoucherView[],
    statusLabel: (status: VoucherView["status"]) => string
): string {
    const lines = [
        headings,
        ...rows.map((row) => [
            formatCode(row.code),
            statusLabel(row.status),
            row.assignedName,
            row.assignedContact,
            row.label,
            String(row.devices),
            row.usedSeconds === null ? "" : String(Math.round(row.usedSeconds / 60)),
            row.limitMinutes === null ? "" : String(row.limitMinutes),
            row.usedBytes === null ? "" : String(Math.round(row.usedBytes / 1048576)),
            row.limitMegabytes === null ? "" : String(row.limitMegabytes),
            row.expiresAt,
            row.createdAt
        ])
    ];
    return lines.map((cells) => `${cells.map(csvCell).join(",")}\r\n`).join("");
}
