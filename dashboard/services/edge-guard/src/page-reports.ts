/**
 * Asking browsers what a page loads, and keeping what they answer until Polaris reads
 * it (see `waf-scripts.ts` in core for what is kept and why it can be sent to anybody).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { createPageLoadLog, PAGE_REPORT_POLICY } from "@polaris/core";

export const pageLoads = createPageLoadLog();

const REPORT_ONLY = "content-security-policy-report-only";
/** A report is a few hundred bytes. */
const REPORT_MAX = 16 * 1024;

/** The response headers with the question added, beside any policy the site is itself
 *  trying out. Only on a page, and only when that site is due to be asked. */
export function askWhatLoads(
    headers: Record<string, string | string[]>,
    host: string,
    now = Date.now()
): Record<string, string | string[]> {
    const type = String(headers["content-type"] ?? "").toLowerCase();
    if (!type.startsWith("text/html") || !pageLoads.due(host, now)) return headers;
    const own = headers[REPORT_ONLY];
    return { ...headers, [REPORT_ONLY]: [...(own === undefined ? [] : [own].flat()), PAGE_REPORT_POLICY] };
}

/** Take one report. Answered the same whatever it held: its sender is owed nothing. */
export async function takePageReport(
    req: IncomingMessage,
    res: ServerResponse,
    host: string,
    from: string | null
): Promise<void> {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
        for await (const chunk of req as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > REPORT_MAX) break;
            chunks.push(chunk);
        }
        if (size <= REPORT_MAX)
            pageLoads.add(host, Buffer.concat(chunks).toString("utf8"), from ?? "", Date.now());
    } catch {
        // The visitor left halfway.
    }
    if (res.destroyed) return;
    res.writeHead(204, { "cache-control": "no-store" });
    res.end();
}
