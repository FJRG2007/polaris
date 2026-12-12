"use client";

/**
 * The invite dialog's person field: type a name, a username or a whole email,
 * and the people of this Polaris who match are suggested underneath, each with
 * their photo, name and username. Members and people already asked are shown
 * disabled with the reason. Whatever is typed can still be sent as is - a whole
 * email of somebody with no account is invited by link, as before.
 *
 * Looked up on the server (`searchOrgInviteesAction`) a moment after typing
 * stops; an answer to an older query than the one on screen is dropped.
 * A combobox: arrows move, Enter picks, Escape closes.
 */

import * as core from "@polaris/core";
import { Avatar } from "@/components/avatar";
import { cn, Input, settingType } from "@polaris/ui";
import type { InviteCandidate } from "@/lib/orgs/invite-search";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { searchOrgInviteesAction } from "@/app/(app)/account/organizations/actions";

/** How long typing has to pause before the server is asked. */
const DEBOUNCE_MS = 200;

/** What picking a suggestion puts in the field: the username the invitation is
 *  sent to, or null when the account has none to send it by. */
export function inviteIdentifier(person: Pick<InviteCandidate, "username">): string | null {
    return person.username ? person.username : null;
}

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
    const listId = useId();
    const [people, setPeople] = useState<InviteCandidate[]>([]);
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [active, setActive] = useState(-1);
    const latest = useRef(0);

    const term = value.trim();
    const searchable = core.orgInviteSearchSchema.safeParse({ query: value }).success;

    useEffect(() => {
        const ticket = ++latest.current;
        if (!searchable) {
            setPeople([]);
            setLoading(false);
            setError(null);
            return;
        }
        setLoading(true);
        const timer = window.setTimeout(() => {
            void searchOrgInviteesAction(orgId, term)
                .catch(() => ({ people: undefined, error: t("people.invite.searchFailed") }))
                .then((result) => {
                    // A newer query has been typed since: its answer is the one that counts.
                    if (ticket !== latest.current) return;
                    setLoading(false);
                    setError(result.error ?? null);
                    setPeople(result.people ?? []);
                    setActive(-1);
                });
        }, DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [orgId, term, searchable, t]);

    const pickable = (person: InviteCandidate) => person.status === null && inviteIdentifier(person) !== null;

    function pick(person: InviteCandidate) {
        const identifier = inviteIdentifier(person);
        if (!pickable(person) || !identifier) return;
        onChange(identifier);
        setOpen(false);
    }

    function move(step: 1 | -1) {
        if (people.length === 0) return;
        let next = active;
        for (let tries = 0; tries < people.length; tries++) {
            next = (next + step + people.length) % people.length;
            if (pickable(people[next]!)) break;
        }
        setActive(next);
        setOpen(true);
    }

    function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (event.key === "ArrowDown") {
            event.preventDefault();
            move(1);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            move(-1);
        } else if (event.key === "Enter" && open && active >= 0 && people[active]) {
            // Enter on a highlighted suggestion picks it; otherwise the form sends what is typed.
            event.preventDefault();
            pick(people[active]);
        } else if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        }
    }

    const showList = open && searchable;
    const optionId = (index: number) => `${listId}-option-${index}`;

    return (
        <div className="flex min-w-0 flex-col gap-1">
            <Input
                autoFocus
                role="combobox"
                aria-expanded={showList}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
                value={value}
                placeholder={placeholder}
                className="h-9"
                disabled={disabled}
                maxLength={254}
                autoComplete="off"
                onChange={(event) => {
                    onChange(event.target.value);
                    setOpen(true);
                }}
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onKeyDown={onKeyDown}
            />
            {showList ? (
                <div className="border-border flex max-h-64 flex-col overflow-y-auto overscroll-contain rounded-md border">
                    <ul id={listId} role="listbox" aria-label={t("people.invite.suggestions")} className="flex flex-col">
                        {people.map((person, index) => {
                            const reason =
                                person.status === "member"
                                    ? t("people.invite.alreadyMember")
                                    : person.status === "invited"
                                      ? t("people.invite.alreadyInvited")
                                      : inviteIdentifier(person) === null
                                        ? t("people.invite.noUsername")
                                        : null;
                            return (
                                <li
                                    key={person.id}
                                    id={optionId(index)}
                                    role="option"
                                    aria-selected={index === active}
                                    aria-disabled={reason !== null}
                                    className={cn(
                                        "flex min-w-0 items-center gap-2 px-2 py-1.5",
                                        reason ? "opacity-60" : "hover:bg-muted cursor-pointer",
                                        index === active && "bg-muted"
                                    )}
                                    // Keeps the field focused, so the pick lands before blur closes the list.
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={() => pick(person)}
                                >
                                    <Avatar person={{ id: person.id, name: person.name }} size={28} />
                                    <div className="flex min-w-0 flex-1 flex-col">
                                        <span className={cn(settingType.body, "truncate")} title={person.name}>
                                            {person.name}
                                        </span>
                                        {person.username ? (
                                            <span className={cn(settingType.hint, "truncate")} title={`@${person.username}`}>
                                                @{person.username}
                                            </span>
                                        ) : null}
                                    </div>
                                    {reason ? <span className={cn(settingType.hint, "shrink-0")}>{reason}</span> : null}
                                </li>
                            );
                        })}
                    </ul>
                    {people.length === 0 ? (
                        <p className={cn(settingType.hint, "px-2 py-1.5")} role="status">
                            {loading ? t("people.invite.searching") : (error ?? t("people.invite.noMatch"))}
                        </p>
                    ) : error ? (
                        <p className={cn(settingType.hint, "px-2 py-1.5")} role="status">
                            {error}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
