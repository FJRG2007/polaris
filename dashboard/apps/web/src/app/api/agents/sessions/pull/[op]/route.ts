/**
 * Reviewing a session's pull request: its files, a review, and its reviewers,
 * assignees and labels. Each step finds the session again as the person asking.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { actionRoute } from "@/lib/poll-route";
import { requirePermission } from "@/lib/session";
import * as pulls from "@/lib/agents/session-pr-review";
import { getSession, type SessionView } from "@/lib/agents/session-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const path = z.string().min(1).max(1024);

function step<S extends z.ZodRawShape>(
    shape: S,
    run: (
        session: SessionView,
        userId: string,
        input: z.infer<z.ZodObject<S>>
    ) => Promise<unknown>,
    read = false
) {
    return actionRoute(
        z.object({ sessionId: z.string().uuid(), input: z.object(shape) }),
        async ({ sessionId, input }) => {
            const user = await requirePermission("agents.manage");
            if (user.viewingAs && !read) return { ok: false, problem: "notAllowed" };
            const session = await getSession(sessionId, user.id);
            return session
                ? run(session, user.id, input as z.infer<z.ZodObject<S>>)
                : { ok: false, problem: "noPull" };
        },
        { maxBody: 512 * 1024 }
    );
}

const STEPS: Record<string, (request: Request) => Promise<Response>> = {
    files: step({}, (session, userId) => pulls.pullFiles(session, userId), true),
    choices: step({}, (session, userId) => pulls.pullChoices(session, userId), true),
    choose: step(
        {
            kind: z.enum(pulls.PEOPLE_KINDS),
            name: z.string().min(1).max(100),
            on: z.boolean()
        },
        pulls.setPullChoice
    ),
    review: step(
        {
            event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]),
            body: z.string().trim().max(60_000),
            commit: z.string().regex(/^[0-9a-f]{40,64}$/i).optional(),
            comments: z
                .array(
                    z.object({
                        path,
                        line: z.number().int().positive(),
                        side: z.enum(["LEFT", "RIGHT"]),
                        body: z.string().trim().min(1).max(10_000)
                    })
                )
                .max(100)
        },
        pulls.submitPullReview
    )
};

export async function POST(
    request: Request,
    { params }: { params: Promise<{ op: string }> }
): Promise<Response> {
    const { op } = await params;
    const run = Object.hasOwn(STEPS, op) ? STEPS[op] : undefined;
    // i18n-ignore: a status body no screen shows
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return run(request);
}
