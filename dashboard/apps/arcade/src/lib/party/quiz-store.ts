/** Saved quizzes. Every read and write names the owner, so one account can never
 *  reach another's. */

import { prisma } from "@polaris/db";
import { MAX_IMAGE_CHARS, MAX_QUESTIONS, quizSchema, type Quiz } from "./schema";

export const MAX_QUIZZES = 100;
/** The largest a quiz can be as JSON: every question with an image. */
export const MAX_BODY = MAX_QUESTIONS * (MAX_IMAGE_CHARS + 2_000);

export interface QuizSummary {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
}

export async function listQuizzes(ownerId: string): Promise<QuizSummary[]> {
    // The questions are left out: with images they are megabytes a quiz
    const rows = await prisma.arcadeQuiz.findMany({
        where: { ownerId },
        orderBy: { updatedAt: "desc" },
        take: MAX_QUIZZES,
        select: { id: true, title: true, updatedAt: true }
    });
    return rows.map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: row.updatedAt.toISOString()
    }));
}

export async function ownedQuiz(ownerId: string, id: string): Promise<Quiz | null> {
    const row = await prisma.arcadeQuiz.findFirst({
        where: { id, ownerId },
        select: { title: true, questions: true }
    });
    const quiz = row ? quizSchema.safeParse(row) : null;
    return quiz?.success ? quiz.data : null;
}

/** The new quiz's id, or null where the account holds as many as it may. */
export async function createQuiz(ownerId: string, quiz: Quiz): Promise<string | null> {
    if ((await prisma.arcadeQuiz.count({ where: { ownerId } })) >= MAX_QUIZZES) return null;
    const row = await prisma.arcadeQuiz.create({
        data: { ownerId, title: quiz.title, questions: quiz.questions },
        select: { id: true }
    });
    return row.id;
}

export async function saveQuiz(ownerId: string, id: string, quiz: Quiz): Promise<boolean> {
    const { count } = await prisma.arcadeQuiz.updateMany({
        where: { id, ownerId },
        data: { title: quiz.title, questions: quiz.questions }
    });
    return count > 0;
}

export async function deleteQuiz(ownerId: string, id: string): Promise<boolean> {
    const { count } = await prisma.arcadeQuiz.deleteMany({ where: { id, ownerId } });
    return count > 0;
}
