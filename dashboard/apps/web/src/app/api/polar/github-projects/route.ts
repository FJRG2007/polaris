// GitHub Projects of the person's own sign-in: GET lists them or reads a board,
// POST moves one card.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import * as projects from "@/lib/polar/issues/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown): Response {
    if (!(error instanceof projects.ProjectError))
        console.error("polaris: could not work on a project board:", error);
    // i18n-ignore: a code the screen words
    return wireAnswer({
        error: error instanceof projects.ProjectError ? error.code : "unreachable"
    });
}

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    const query = projects.projectQuerySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams)
    );
    // i18n-ignore: a status body no screen shows
    if (!query.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const { project, login } = query.data;
    try {
        if (project && login) {
            const board = await projects.readBoard(user.id, project, login);
            // i18n-ignore: a code the screen words
            return wireAnswer(board ? { board } : { error: "notConnected" });
        }
        const found = await projects.listProjects(user.id);
        // i18n-ignore: a code the screen words
        return wireAnswer(found ? { projects: found } : { error: "notConnected" });
    } catch (error) {
        return failure(error);
    }
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = projects.projectMoveSchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    try {
        const moved = await projects.moveCard(user.id, body.data);
        // i18n-ignore: a code the screen words
        return wireAnswer(moved ? { ok: true } : { error: "notConnected" });
    } catch (error) {
        return failure(error);
    }
}
