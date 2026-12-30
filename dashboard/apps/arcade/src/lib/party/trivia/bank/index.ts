/**
 * The built-in questions, one file per language and category. Server only: the
 * right answer is the first option of each, so none of this is sent to a screen.
 * A new language is its folder here and its line in `BANKS`.
 */

import type { Quiz } from "../../schema";
import type { BankQuestion } from "../play";
import enSports from "./en-US/sports.json";
import esSports from "./es-ES/sports.json";
import enHistory from "./en-US/history.json";
import enScience from "./en-US/science.json";
import enGeneral from "./en-US/general.json";
import esHistory from "./es-ES/history.json";
import esScience from "./es-ES/science.json";
import esGeneral from "./es-ES/general.json";
import enGeography from "./en-US/geography.json";
import esGeography from "./es-ES/geography.json";
import enEntertainment from "./en-US/entertainment.json";
import esEntertainment from "./es-ES/entertainment.json";
import { CATEGORIES, type BuiltInCategory } from "../options";

export interface StoredQuestion {
    readonly id: string;
    readonly level: number;
    readonly question: string;
    /** Four, the first the right one; shuffled as it is asked. */
    readonly options: readonly string[];
    readonly note?: string;
}

const bank = (
    files: readonly StoredQuestion[][]
): Record<BuiltInCategory, StoredQuestion[]> =>
    Object.fromEntries(
        CATEGORIES.map((category, index) => [category, files[index]!])
    ) as Record<BuiltInCategory, StoredQuestion[]>;

export const BANKS = {
    "en-US": bank([enGeography, enHistory, enScience, enSports, enEntertainment, enGeneral]),
    "es-ES": bank([esGeography, esHistory, esScience, esSports, esEntertainment, esGeneral])
};

/** The bank in `locale`: its language's, or else English. */
export function localeBank(locale: string | undefined) {
    const language = locale?.split("-")[0];
    const found = Object.entries(BANKS).find(([each]) => each.split("-")[0] === language);
    return found?.[1] ?? BANKS["en-US"];
}

/** Every question of a match: the built-in ones, and the host's own as one more
 *  slice of the wheel. */
export function triviaBank(locale: string | undefined, custom: Quiz | null): BankQuestion[] {
    const builtIn = localeBank(locale);
    return [
        ...CATEGORIES.flatMap((category) =>
            builtIn[category].map((each) => ({
                id: each.id,
                category,
                level: each.level as 1 | 2 | 3,
                text: each.question,
                options: each.options,
                correct: [0],
                note: each.note ?? null,
                image: null
            }))
        ),
        ...(custom?.questions ?? []).map((each, index) => ({
            id: `own-${index}`,
            category: "custom" as const,
            level: 0 as const,
            text: each.text,
            options: each.options,
            correct: each.correct,
            note: null,
            image: each.image
        }))
    ];
}
