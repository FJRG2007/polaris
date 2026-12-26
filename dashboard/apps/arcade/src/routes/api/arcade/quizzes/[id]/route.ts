/** One of the reader's own quizzes: GET, PUT or DELETE. Somebody else's is not
 *  found, the same as one that does not exist. */

import { z } from "zod";
import * as http from "../../../../../lib/party/http";
import { player } from "../../../../../lib/party/player";
import { quizSchema } from "../../../../../lib/party/schema";
import * as quizzes from "../../../../../lib/party/quiz-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

async function asked(context: Context) {
    const user = await player(false);
    if (user instanceof Response) return user;
    const id = z
        .string()
        .uuid()
        .safeParse((await context.params).id);
    return id.success ? { userId: user.id, id: id.data } : http.refuse("missing");
}

export async function GET(_request: Request, context: Context): Promise<Response> {
    const at = await asked(context);
    if (at instanceof Response) return at;
    const quiz = await quizzes.ownedQuiz(at.userId, at.id);
    return quiz ? http.answer({ quiz }) : http.refuse("missing");
}

export async function PUT(request: Request, context: Context): Promise<Response> {
    const at = await asked(context);
    if (at instanceof Response) return at;
    const quiz = await http.readBody(request, quizSchema, quizzes.MAX_BODY);
    if (!quiz) return http.refuse("invalid");
    const saved = await quizzes.saveQuiz(at.userId, at.id, quiz);
    return saved ? http.answer({ id: at.id }) : http.refuse("missing");
}

export async function DELETE(_request: Request, context: Context): Promise<Response> {
    const at = await asked(context);
    if (at instanceof Response) return at;
    const gone = await quizzes.deleteQuiz(at.userId, at.id);
    return gone ? http.answer({ ok: true }) : http.refuse("missing");
}
