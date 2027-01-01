/**
 * Ready-made quizzes: a quiz built from the built-in questions of the chosen
 * categories, in the reader's language, played like a quiz of one's own. Server
 * only, as the bank is.
 */

import { localeBank } from "./index";
import type { ReadyQuiz } from "../ready-options";
import { questionSchema, type Question, type Quiz } from "../../schema";

/** The seconds a ready-made question gives. */
const SECONDS = 20;

function shuffled<T>(items: readonly T[], random: () => number): T[] {
    const out = [...items];
    for (let index = out.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [out[index], out[other]] = [out[other]!, out[index]!];
    }
    return out;
}

/** `count` questions, as evenly from each category as they last, easier ones
 *  first, each with its options shuffled. */
export function readyQuiz(
    locale: string | undefined,
    wish: ReadyQuiz,
    random: () => number = Math.random
): Quiz {
    const bank = localeBank(locale);
    const pools = wish.categories.map((category) =>
        shuffled(bank[category], random).flatMap((stored): (Question & { level: number })[] => {
            const order = shuffled(
                stored.options.map((_, index) => index),
                random
            );
            const asked = questionSchema.safeParse({
                text: stored.question,
                options: order.map((index) => stored.options[index]!),
                correct: [order.indexOf(0)],
                seconds: SECONDS,
                image: null
            });
            return asked.success ? [{ ...asked.data, level: stored.level }] : [];
        })
    );
    const picked: (Question & { level: number })[] = [];
    for (
        let round = 0;
        picked.length < wish.count && pools.some((pool) => pool.length > round);
        round++
    )
        for (const pool of pools)
            if (pool[round] && picked.length < wish.count) picked.push(pool[round]!);
    const questions = shuffled(picked, random)
        .sort((a, b) => a.level - b.level)
        .map(({ level: _level, ...question }) => question);
    return { title: wish.title, questions };
}
