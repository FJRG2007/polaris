/**
 * The server's side of `call-share-report`: one line per report, with a ceiling
 * per process so a browser in a loop cannot fill the log. Server-only.
 */

import type { ShareReport } from "@/app/(app)/chat/call-share-report";

/** Two ends reporting four times a minute: room for some thirty shares at once. */
export const SHARE_LINES_PER_MINUTE = 240;

let minute = 0;
let lines = 0;

export function logShareReport(report: ShareReport, now: number = Date.now()): boolean {
    const current = Math.floor(now / 60_000);
    if (current !== minute) {
        minute = current;
        lines = 0;
    }
    if (++lines > SHARE_LINES_PER_MINUTE) return false;
    console.info(`polaris: call share stats ${JSON.stringify(report)}`);
    return true;
}
