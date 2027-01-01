/** The reader's own quizzes: GET their list, POST a new one. GET with `ready`
 *  instead answers a ready-made quiz, to be played on this device. */

import * as http from "../../../../lib/party/http";
import { player } from "../../../../lib/party/player";
import { quizSchema } from "../../../../lib/party/schema";
import * as quizzes from "../../../../lib/party/quiz-store";
import { readyQuiz } from "../../../../lib/party/trivia/bank/ready-made";
import { readySchema } from "../../../../lib/party/trivia/ready-options";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const query = new URL(request.url).searchParams;
    if (query.has("ready")) {
        const wish = readySchema.safeParse({
            categories: (query.get("ready") ?? "").split(",").filter(Boolean),
            count: Number(query.get("count")),
            title: query.get("title") ?? ""
        });
        if (!wish.success) return http.refuse("invalid");
        const quiz = readyQuiz(query.get("locale")?.slice(0, 16) ?? undefined, wish.data);
        return quiz.questions.length > 0 ? http.answer({ quiz }) : http.refuse("missing");
    }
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
