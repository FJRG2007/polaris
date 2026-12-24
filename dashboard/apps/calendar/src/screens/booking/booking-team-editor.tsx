"use client";

/**
 * Who a booking page books time with: its owner alone, every host at once (a
 * time is offered only when all are free), or one free host per booking, taken
 * in turn. Hosts are people the page is shared with as co-hosts; the server
 * refuses anybody else.
 */

import { Plus, X } from "lucide-react";
import { useCalendarT } from "../i18n";
import { useEffect, useState } from "react";
import { FieldRow, GroupHeading } from "../ui";
import { Button, Input, Select } from "@polaris/ui";
import { shareTargetsAction } from "../../actions/sharing";
import { HOST_MODES, type BookingRules } from "../../lib/scheduling-schemas";

type Person = { readonly id: string; readonly name: string };

export function BookingTeamEditor({
    hosts,
    known,
    onChange,
    error
}: {
    hosts: BookingRules["hosts"];
    /** Names of the hosts the page already has, by id. */
    known: readonly Person[];
    onChange: (hosts: BookingRules["hosts"]) => void;
    error: string | null;
}) {
    const t = useCalendarT();
    const [names, setNames] = useState<ReadonlyMap<string, string>>(
        () => new Map(known.map((person) => [person.id, person.name]))
    );
    const [term, setTerm] = useState("");
    const [found, setFound] = useState<readonly Person[]>([]);

    useEffect(() => {
        const query = term.trim();
        if (query.length < 2) {
            setFound([]);
            return;
        }
        let live = true;
        const timer = setTimeout(() => {
            void shareTargetsAction(query)
                .then((answer) => {
                    if (live && answer.ok) setFound(answer.people.slice(0, 8));
                })
                .catch(() => undefined);
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [term]);

    const add = (person: Person) => {
        setNames((current) => new Map(current).set(person.id, person.name));
        if (!hosts.userIds.includes(person.id) && hosts.userIds.length < 20)
            onChange({ ...hosts, userIds: [...hosts.userIds, person.id] });
        setTerm("");
        setFound([]);
    };

    return (
        <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
            <GroupHeading>{t("bookingPage.sectionHosts")}</GroupHeading>
            <FieldRow label={t("bookingPage.hostMode")} htmlFor="bp-host-mode" error={error}>
                <Select
                    id="bp-host-mode"
                    value={hosts.mode}
                    onValueChange={(mode) =>
                        onChange({ ...hosts, mode: mode as BookingRules["hosts"]["mode"] })
                    }
                    options={HOST_MODES.map((mode) => ({
                        value: mode,
                        label: t(`bookingPage.hostModes.${mode}`)
                    }))}
                    aria-label={t("bookingPage.hostMode")}
                    className="w-full sm:w-72"
                />
            </FieldRow>
            <p className="text-xs text-foreground-subtle">
                {t(`bookingPage.hostModeHints.${hosts.mode}`)}
            </p>
            {hosts.mode === "single" ? null : (
                <>
                    {hosts.userIds.length > 0 ? (
                        <ul className="flex flex-wrap gap-2">
                            {hosts.userIds.map((id) => (
                                <li
                                    key={id}
                                    className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border px-2 py-0.5"
                                >
                                    <span className="min-w-0 truncate" title={names.get(id) ?? id}>
                                        {names.get(id) ?? t("bookingPage.hostUnknown")}
                                    </span>
                                    <Button
                                        size="icon-sm"
                                        variant="ghost"
                                        onClick={() =>
                                            onChange({
                                                ...hosts,
                                                userIds: hosts.userIds.filter((entry) => entry !== id)
                                            })
                                        }
                                        aria-label={t("bookingPage.removeHost")}
                                        title={t("bookingPage.removeHost")}
                                    >
                                        <X />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <FieldRow label={t("bookingPage.addHost")} htmlFor="bp-host-search">
                        <Input
                            id="bp-host-search"
                            value={term}
                            onChange={(event) => setTerm(event.target.value)}
                            placeholder={t("bookingPage.hostSearch")}
                            autoComplete="off"
                            maxLength={100}
                        />
                    </FieldRow>
                    {found.length > 0 ? (
                        <ul className="flex flex-col gap-1">
                            {found.map((person) => (
                                <li key={person.id}>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="w-full justify-start"
                                        disabled={hosts.userIds.includes(person.id)}
                                        onClick={() => add(person)}
                                    >
                                        <Plus />
                                        <span className="min-w-0 truncate" title={person.name}>{person.name}</span>
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <p className="text-xs text-foreground-subtle">{t("bookingPage.hostsHint")}</p>
                </>
            )}
        </section>
    );
}
