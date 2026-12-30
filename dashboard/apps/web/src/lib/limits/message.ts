/**
 * A reached quota, put into words for whoever hit it.
 */

import { LimitReached } from "@/lib/limits/room";
import { getTranslations } from "@/lib/i18n/request";

/** The sentence for a `LimitReached`; anything else is thrown on. */
export async function limitRefusal(caught: unknown): Promise<string> {
    if (!(caught instanceof LimitReached)) throw caught;
    return (await getTranslations("common"))("limits.reached", { max: caught.max });
}
