/**
 * Where browsers send what the report-only page policy (lib/integrity/csp)
 * would have refused: the legacy `report-uri` body (`application/csp-report`)
 * and the Reporting API's (`application/reports+json`, from `report-to`).
 * Each report is validated, reduced and kept (lib/integrity/csp-reports) for
 * Management > Security, and logged as one line.
 *
 * No session: a browser sends these on its own. Bounded so nobody can use it
 * to fill the log or the store: a capped body, a cap per address and per
 * process each minute, and a store with a fixed number of rows.
 */

import { z } from "zod";
import { clientIp } from "@/lib/request-context";
import { readCappedBody } from "@/lib/request-body";
import * as reports from "@/lib/integrity/csp-reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 16 * 1024;
const PER_MINUTE = 120;
const PER_ADDRESS = 20;
/** Reports one Reporting API body may carry that are looked at. */
const PER_BODY = 10;
let minuteSeen = 0;
let count = 0;
const perAddress = new Map<string, number>();

/** Cut, not refused: a long page address is still a report worth keeping. */
const field = z
    .string()
    .transform((value) => value.slice(0, 2_048))
    .optional();
const line = z.number().int().min(0).max(10_000_000).optional();
const legacySchema = z.object({
    "csp-report": z.object({
        "document-uri": field,
        "violated-directive": field,
        "effective-directive": field,
        "blocked-uri": field,
        "source-file": field,
        "line-number": line,
        "script-sample": field
    })
});
const reportingSchema = z
    .array(
        z.object({
            type: z.string().max(64),
            body: z
                .object({
                    documentURL: field,
                    effectiveDirective: field,
                    blockedURL: field,
                    sourceFile: field,
                    lineNumber: line,
                    sample: field
                })
                .partial()
                .optional()
        })
    )
    .max(100);

function incoming(raw: unknown): reports.Incoming[] {
    const legacy = legacySchema.safeParse(raw);
    if (legacy.success) {
        const r = legacy.data["csp-report"];
        return [
            {
                directive: r["effective-directive"] ?? r["violated-directive"],
                blocked: r["blocked-uri"],
                document: r["document-uri"],
                source: r["source-file"],
                line: r["line-number"],
                sample: r["script-sample"]
            }
        ];
    }
    const modern = reportingSchema.safeParse(raw);
    if (!modern.success) return [];
    return modern.data
        .filter((r) => r.type === "csp-violation" && r.body)
        .slice(0, PER_BODY)
        .map(({ body }) => ({
            directive: body?.effectiveDirective,
            blocked: body?.blockedURL,
            document: body?.documentURL,
            source: body?.sourceFile,
            line: body?.lineNumber,
            sample: body?.sample
        }));
}

/** Whether this report still fits this minute's budget, overall and for its sender. */
async function admitted(): Promise<boolean> {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== minuteSeen) {
        minuteSeen = minute;
        count = 0;
        perAddress.clear();
    }
    if (++count > PER_MINUTE) return false;
    const address = (await clientIp().catch(() => undefined)) ?? "unknown";
    const seen = (perAddress.get(address) ?? 0) + 1;
    perAddress.set(address, seen);
    return seen <= PER_ADDRESS;
}

export async function POST(request: Request): Promise<Response> {
    const done = new Response(null, { status: 204 });
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY) return done;
    if (!(await admitted())) return done;
    // Read no further than the cap: `content-length` is the sender's claim, and
    // a chunked body carries none.
    const body = await readCappedBody(request, MAX_BODY).catch(() => null);
    if (!body || body.byteLength === 0) return done;
    const text = new TextDecoder().decode(body);
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return done;
    }
    const now = Date.now();
    for (const report of incoming(raw)) {
        const violation = reports.reduce(report, now);
        if (!violation) continue;
        reports.record(violation);
        console.warn(
            `polaris: csp report-only: ${violation.directive} blocked ${violation.blocked}${violation.sink ? ` (${violation.sink})` : ""} on ${violation.page}${violation.source ? ` from ${violation.source}` : ""}`
        );
    }
    return done;
}
