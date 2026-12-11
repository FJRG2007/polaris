/**
 * Shares of an organization's things worded for the reader: each thing's kind
 * and the capability in their language, and where it opens. One wording for the
 * People page's outside collaborators and its per-person access panel.
 * Server-only.
 */

import * as core from "@polaris/core";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { shareHref } from "@/lib/access/sharing-service";
import { WORDED_CAPABILITIES } from "@/lib/access/capability-words";

export interface WordedGrant {
    /** What kind of thing it is, in the reader's language. */
    readonly kind: string;
    /** Where it opens, or null when it has no page of its own. */
    readonly href: string | null;
    /** The capability, as the share dialog words it. */
    readonly capability: string;
}

export async function wordGrants<T extends { subject: string; subjectId: string; capability: string }>(
    grants: readonly T[]
): Promise<(Omit<T, "capability"> & WordedGrant)[]> {
    if (grants.length === 0) return [];
    const [common, components, locale] = await Promise.all([
        getTranslations("common"),
        getTranslations("components"),
        getLocale()
    ]);
    const kind = (subject: string) => {
        if (core.isCoreGrantSubject(subject)) return common(`share.subjects.${subject}` as Parameters<typeof common>[0]);
        const declared = core.appShareSubject(subject);
        return declared?.label[locale] ?? declared?.label["en-US"] ?? subject;
    };
    const capability = (one: string) =>
        WORDED_CAPABILITIES.has(one)
            ? components(`share.capabilities.${one}.label` as Parameters<typeof components>[0])
            : one;
    return Promise.all(
        grants.map(async (grant) => ({
            ...grant,
            kind: kind(grant.subject),
            href: core.isGrantSubject(grant.subject) ? await shareHref(grant.subject, grant.subjectId) : null,
            capability: capability(grant.capability)
        }))
    );
}
