/**
 * Everything people answered to one survey, as a CSV: a row per person and a
 * column per question. Streamed a page at a time, under the same access as the
 * other exports.
 */

import { z } from "zod";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { userHasManage } from "@/lib/session";
import { csvLine } from "@/lib/analytics-export";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { siteAccess } from "@/app/(app)/analytics/site-access";
import { readSurvey, surveyAnswerPage } from "@/lib/analytics-surveys";
import { requireAnalyticsReader } from "@/app/(app)/analytics/reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE = 1000;

const querySchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64),
    id: z.string().uuid()
});

export async function GET(request: Request): Promise<Response> {
    const { user } = await requireAnalyticsReader();
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    // i18n-ignore: status bodies no screen shows
    if (!query.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    const { scopeType, scopeId, id } = query.data;
    const isOperator = await userHasManage(user, "system.manage");
    const access = await siteAccess(user.id, isOperator, scopeType, scopeId);
    const survey = access ? await readSurvey(access.site.id, id) : null;
    // i18n-ignore: status bodies no screen shows
    if (!access || !survey) return NextResponse.json({ error: "Not found" }, { status: 404 });
    // i18n-ignore: status bodies no screen shows
    if (!access.canExport) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { questions } = survey.definition;
    async function* csv(): AsyncGenerator<string> {
        yield csvLine(["at", "path", "finished", ...questions.map((question) => question.text)]);
        for (let cursor: string | null = null, more = true; more; more = cursor !== null) {
            const page = await surveyAnswerPage(survey!, cursor, PAGE);
            for (const row of page.rows) {
                const said = questions.map((question) => {
                    const value = row.answers[question.id];
                    return Array.isArray(value) ? value.join("; ") : String(value ?? "");
                });
                yield csvLine([row.at, row.path, row.done ? "yes" : "no", ...said]);
            }
            cursor = page.next;
        }
    }

    const stem = survey.name.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 60) || "survey";
    const body = Readable.toWeb(
        Readable.from(csv(), { objectMode: false })
    ) as ReadableStream<Uint8Array>;
    return new Response(body, {
        headers: {
            ...downloadTicketHeaders(request),
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="${stem}.csv"`,
            "cache-control": "no-store"
        }
    });
}
