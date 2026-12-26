/**
 * Where a run records the security findings it verified. The run token says
 * which run and repository they belong to; the body never does.
 */

import { authenticateRun } from "@/lib/agents/agent-auth";
import { reportSchema } from "@/lib/code-review/security-findings-schema";
import { recordSecurityReport } from "@/lib/code-review/security-findings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Well above a full report of bounded fields. */
const BODY_MAX = 1_000_000;

export async function POST(request: Request): Promise<Response> {
    const caller = await authenticateRun(request.headers);
    // i18n-ignore read by a machine, not shown to a person
    if (!caller) return Response.json({ error: "not a recognized run" }, { status: 401 });

    const raw = await request.text();
    // i18n-ignore read by a machine, not shown to a person
    if (raw.length > BODY_MAX) return Response.json({ error: "too large" }, { status: 413 });
    let body: unknown;
    try {
        body = JSON.parse(raw);
    } catch {
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "not JSON" }, { status: 400 });
    }
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) {
        const fields = parsed.error.issues.slice(0, 10).map((issue) => issue.path.join("."));
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "invalid report", fields }, { status: 400 });
    }
    const done = await recordSecurityReport(
        { runId: caller.runId, repoId: caller.repoId },
        parsed.data
    );
    // i18n-ignore read by a machine, not shown to a person
    if (!done) return Response.json({ error: "this run records no findings" }, { status: 409 });
    return Response.json(done);
}
