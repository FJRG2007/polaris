"use client";

/**
 * The invite dialog's person field: type a name, a username or a whole email,
 * and the people of this Polaris who match are suggested underneath, each with
 * their photo, name and username. Members and people already asked are shown
 * disabled with the reason. Whatever is typed can still be sent as is - a whole
 * email of somebody with no account is invited by link, as before.
 *
 * The one picker in its text mode (`DirectoryPicker`), asking
 * `searchOrgInviteesAction`, which goes through the lookup guard.
 */

import { useCallback } from "react";
import type { InviteCandidate } from "@/lib/orgs/invite-search";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { searchOrgInviteesAction } from "@/app/(app)/account/organizations/actions";
import {
    DirectoryPicker,
    type DirectoryAnswer,
    type DirectoryHit
} from "@/components/directory-picker";

/** What picking a suggestion puts in the field: the username the invitation is
 *  sent to, or null when the account has none to send it by. */
export function inviteIdentifier(person: Pick<InviteCandidate, "username">): string | null {
    return person.username ? person.username : null;
}

type Invitee = DirectoryHit & { readonly username: string | null };

export function InviteeField({
    orgId,
    value,
    onChange,
    disabled,
    placeholder
}: {
    orgId: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    placeholder?: string;
}) {
    const t = useTranslations("accountOrgs");

    const search = useCallback(
        async (query: string): Promise<DirectoryAnswer<Invitee>> => {
            const answer = await searchOrgInviteesAction(orgId, query).catch(() => ({
                people: undefined,
                error: t("people.invite.searchFailed")
            }));
            const results = (answer.people ?? []).map((person): Invitee => {
                const reason =
                    person.status === "member"
                        ? t("people.invite.alreadyMember")
                        : person.status === "invited"
                          ? t("people.invite.alreadyInvited")
                          : inviteIdentifier(person) === null
                            ? t("people.invite.noUsername")
                            : undefined;
                return {
                    kind: "user",
                    id: person.id,
                    name: person.name,
                    username: person.username,
                    image: person.image,
                    ...(reason ? { unavailable: reason } : {})
                };
            });
            return { results, ...(answer.error ? { error: answer.error } : {}) };
        },
        [orgId, t]
    );

    return (
        <DirectoryPicker<Invitee>
            mode="text"
            autoFocus
            value={value}
            onValueChange={onChange}
            placeholder={placeholder}
            disabled={disabled}
            maxLength={254}
            className="h-9"
            search={search}
            identity={inviteIdentifier}
            empty={t("people.invite.noMatch")}
            listLabel={t("people.invite.suggestions")}
        />
    );
}
