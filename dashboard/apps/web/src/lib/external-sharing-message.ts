/**
 * What a refused share says, in the reader's words.
 *
 * One place, so every share action that can be refused by the organization's
 * level words it the same way and the message always names the level that did it:
 * somebody told "not allowed" has nothing to act on, somebody told "your
 * organization only shares with its own members" knows who to ask.
 */

import { getTranslations } from "@/lib/i18n/request";
import { SharingBlockedError } from "@/lib/external-sharing";
import type { ExternalSharingLevel, SharingAudience } from "@polaris/core";

/** The sentence for a refusal, or null when the error is not one. */
export async function sharingRefusal(caught: unknown): Promise<string | null> {
    if (!(caught instanceof SharingBlockedError)) return null;
    return refusedAudienceText(caught.level, caught.audience);
}

/** The same sentence for somebody a level would refuse, before they are picked. */
export async function refusedAudienceText(
    level: ExternalSharingLevel,
    audience: SharingAudience
): Promise<string> {
    const t = await getTranslations("drive");
    // A link that asks for nothing at the "guests" level is refused for that, not
    // for the level being closed to everybody.
    if (level === "guests" && audience === "link_anyone") {
        return t("extShare.refused.signIn");
    }
    if (level === "members") return t("extShare.refused.members");
    if (level === "existing") return t("extShare.refused.existing");
    return t("extShare.refused.guests");
}
