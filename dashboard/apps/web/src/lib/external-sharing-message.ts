/**
 * What a refused share says, in the reader's words.
 *
 * One place, so every share action that can be refused by the organization's
 * level words it the same way and the message always names the level that did it:
 * somebody told "not allowed" has nothing to act on, somebody told "your
 * organization only shares with its own members" knows who to ask.
 */

import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { SharingBlockedError } from "@/lib/external-sharing";
import { DriveGrantRefused, type DriveGrantProblem } from "@/lib/drive/grant-refusal";
import {
    DRIVE_GRANT_NOTE_MAX,
    type ExternalSharingLevel,
    type SharingAudience
} from "@polaris/core";

const PROBLEM_KEYS = {
    noAction: "access.errors.noAction",
    noPrincipal: "access.errors.noPrincipal",
    principalGone: "errors.recipientGone",
    noteTooLong: "errors.noteTooLong",
    alreadyYours: "errors.alreadyYours"
} as const satisfies Record<DriveGrantProblem, NamespaceKey<"drive">>;

/** What the share forms can get wrong, by the field that has it. */
const FIELD_KEYS: Readonly<Record<string, NamespaceKey<"drive">>> = {
    email: "errors.invalidEmail",
    principalId: "errors.chooseRecipient",
    note: "errors.noteTooLong"
};

/** The sentence for a share form that did not pass its schema. */
export async function shareFormRefusal(error: {
    readonly issues: readonly { readonly path: readonly PropertyKey[] }[];
}): Promise<string> {
    const t = await getTranslations("drive");
    const key = FIELD_KEYS[String(error.issues[0]?.path[0])];
    return t(key ?? "errors.notShareable", { max: DRIVE_GRANT_NOTE_MAX });
}

/** The sentence for a refusal, or null when the error is not one. */
export async function sharingRefusal(caught: unknown): Promise<string | null> {
    if (caught instanceof DriveGrantRefused) {
        const t = await getTranslations("drive");
        return t(PROBLEM_KEYS[caught.problem], { max: DRIVE_GRANT_NOTE_MAX });
    }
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
