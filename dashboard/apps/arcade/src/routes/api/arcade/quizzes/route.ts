/** The reader's own quizzes: GET their list, POST a new one. */

import * as http from "../../../../lib/party/http";
import { player } from "../../../../lib/party/player";
import { quizSchema } from "../../../../lib/party/schema";
import * as quizzes from "../../../../lib/party/quiz-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    return http.answer({ quizzes: await quizzes.listQuizzes(user.id) });
}

export async function POST(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const quiz = await http.readBody(request, quizSchema, quizzes.MAX_BODY);
    if (!quiz) return http.refuse("invalid");
    const id = await quizzes.createQuiz(user.id, quiz);
    return id ? http.answer({ id }) : http.refuse("full");
}
