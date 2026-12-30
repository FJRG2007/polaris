/**
 * An achievement's name and description, in a reader's language. Server only:
 * the hidden ones' texts are kept out of what a browser is sent, so no screen
 * may import this.
 */

import { arcadeCatalogs } from "../../../messages";
import type { Achievement } from "./achievements";
import enUS from "./hidden-words/en-US.json";
import esES from "./hidden-words/es-ES.json";

type Secrets = Record<string, { readonly title: string; readonly body: string }>;

const SECRETS: Record<string, Secrets> = {
    "en-US": enUS,
    "es-ES": esES satisfies typeof enUS
};

export function achievementText(locale: string, achievement: Achievement) {
    if (achievement.hidden) return (SECRETS[locale] ?? SECRETS["en-US"]!)[achievement.words]!;
    const t = arcadeCatalogs.translator(locale, "arcade");
    const key = `progress.achievements.${achievement.words}`;
    return { title: t(`${key}.title` as never), body: t(`${key}.body` as never) };
}
