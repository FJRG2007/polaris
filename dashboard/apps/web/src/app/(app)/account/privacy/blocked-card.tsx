"use client";

/**
 * Everybody this account has decided not to hear from.
 *
 * On the privacy screen rather than in the chat, because a block is not a chat
 * setting: it stops a friend request and a search result as well as a message,
 * and somebody whose chat has been switched off still has a list. It is also
 * the only place a block can be lifted without going and finding the person -
 * which matters, since the point of blocking somebody is not having them in
 * front of you.
 *
 * Nothing here is added from this screen. A block is set where somebody is,
 * from the menu on their name, and a picker that let one be typed in from a
 * settings page would be a way to search for people you have already said you
 * do not want to see.
 */

import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";
import type { SearchField } from "@polaris/core/search-text";
import { useState } from "react";
import { ShieldBan } from "lucide-react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { Avatar } from "@/components/avatar";
import { unblockPersonAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { BlockedPerson } from "@/lib/blocks";
import { PersonName, PersonRow, RealNames } from "@/components/person-name";
import { Button, Card, CardBody, CardHeader, CardTitle, cn, settingType } from "@polaris/ui";

/** A blocked person is found by name. */
const PERSON_FIELDS: readonly SearchField<BlockedPerson>[] = [{ text: (person) => person.name }];

export function BlockedCard({ people }: { people: readonly BlockedPerson[] }) {
    const router = useRouter();
    const t = useTranslations("accountPrivacy");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const blockedFilter = useListFilter(people, PERSON_FIELDS);

    const letThrough = async (person: BlockedPerson) => {
        setBusy(person.id);
        setError("");
        const result = await runAction(() => unblockPersonAction({ userId: person.id }), setError);
        setBusy("");
        if (!result?.error) router.refresh();
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("blocked.title")}</CardTitle>
            </CardHeader>
            {/* Everybody here is named by the account the block was placed on,
                not by whatever this reader calls them. The row was contradicting
                itself: the visible name became the nickname while the unblock
                button's label kept the account name, so the screen and a screen
                reader announced different people for the same row - and lifting
                a block is the same act as lifting a ban, which is already drawn
                this way. See `contact-names` for where a nickname does belong. */}
            <RealNames>
                <CardBody className="flex flex-col gap-3 p-3">
                    <p className={settingType.hint}>{t("blocked.description")}</p>

                    {blockedFilter.offered && (
                        <ListFilter value={blockedFilter.query} onChange={blockedFilter.setQuery} />
                    )}
                    {people.length === 0 ? (
                        <p className={settingType.hint}>{t("blocked.empty")}</p>
                    ) : blockedFilter.shown.length === 0 ? (
                        <ListFilterEmpty query={blockedFilter.term} className={settingType.hint} />
                    ) : (
                        <ul className="flex flex-col gap-1">
                            {blockedFilter.shown.map((person) => (
                                <PersonRow
                                    as="li"
                                    key={person.id}
                                    personId={person.id}
                                    className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                                >
                                    <Avatar person={person} size={24} />
                                    <span
                                        className={cn(settingType.body, "min-w-0 flex-1 truncate")}
                                        title={person.name}
                                    >
                                        <PersonName id={person.id} name={person.name} />
                                    </span>
                                    <Button
                                        size="xs"
                                        variant="ghost"
                                        disabled={busy === person.id}
                                        aria-label={t("blocked.unblockNamed", {
                                            name: person.name
                                        })}
                                        title={t("blocked.unblock")}
                                        onClick={() => void letThrough(person)}
                                    >
                                        <ShieldBan className="size-3.5" />
                                    </Button>
                                </PersonRow>
                            ))}
                        </ul>
                    )}

                    {error && (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    )}
                </CardBody>
            </RealNames>
        </Card>
    );
}
