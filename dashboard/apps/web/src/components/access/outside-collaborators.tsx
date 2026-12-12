"use client";

/**
 * The people an organization handed one of its things to without putting them
 * on its roster: each person, and every thing they hold, with the way back to
 * it and a button that takes the access away.
 *
 * Removing is optimistic: the row goes at once and comes back, with the reason,
 * if the server refuses. The server checks again that the caller may share the
 * thing (`revokeShareAction`), the same check its own share dialog runs.
 */

import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { useConfirm } from "@/components/confirm-dialog";
import { ExternalLink, UserRoundX, X } from "lucide-react";
import { revokeShareAction } from "@/app/(app)/access-actions";
import { PersonName, PersonRow } from "@/components/person-name";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Badge,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

export interface OutsideGrantRow {
    readonly grantId: string;
    readonly subject: string;
    readonly subjectId: string;
    /** The thing's own name, or null when its kind has none this page reads. */
    readonly name: string | null;
    /** What kind of thing it is, in the reader's language ("un equipo remoto"). */
    readonly kind: string;
    /** Where it opens, or null when it has no page of its own. */
    readonly href: string | null;
    /** The capability, as the share dialog words it. */
    readonly capability: string;
}

export interface OutsideCollaboratorRow {
    readonly userId: string;
    readonly name: string;
    readonly grants: readonly OutsideGrantRow[];
}

export function OutsideCollaborators({
    people: initial
}: {
    people: readonly OutsideCollaboratorRow[];
}) {
    const t = useTranslations("accountOrgs");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const [people, setPeople] = useState(initial);

    if (people.length === 0) return null;

    async function revoke(person: OutsideCollaboratorRow, grant: OutsideGrantRow) {
        const what = grant.name ?? grant.kind;
        const ok = await confirm({
            title: t("people.outside.revokeTitle", { what }),
            description: t("people.outside.revokeBody", { name: person.name }),
            confirmLabel: t("people.outside.revoke"),
            danger: true
        });
        if (!ok) return;
        const before = people;
        setPeople((current) =>
            current
                .map((entry) =>
                    entry.userId === person.userId
                        ? {
                              ...entry,
                              grants: entry.grants.filter((one) => one.grantId !== grant.grantId)
                          }
                        : entry
                )
                .filter((entry) => entry.grants.length > 0)
        );
        const result = await revokeShareAction(grant.subject, grant.subjectId, grant.grantId).catch(
            () => ({
                error: t("people.outside.revokeFailed")
            })
        );
        if (result.error) {
            setPeople(before);
            toast.show({ title: result.error });
            return;
        }
        toast.show({ title: t("people.outside.revoked") });
    }

    return (
        <Card>
            {confirmElement}
            <CardHeader className="flex flex-col gap-1">
                <CardTitle className="flex items-center gap-2">
                    <UserRoundX className="size-4 shrink-0" /> {t("people.outside.title")}
                </CardTitle>
                <p className={settingType.hint}>{t("people.outside.hint")}</p>
            </CardHeader>
            <CardBody className="flex flex-col gap-1">
                {people.map((person) => (
                    <PersonRow
                        key={person.userId}
                        personId={person.userId}
                        className="hover:bg-muted flex flex-wrap items-start gap-3 rounded-md px-2 py-1.5"
                    >
                        <Avatar person={{ id: person.userId, name: person.name }} size={32} />
                        <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                            <p className={cn(settingType.body, "truncate")} title={person.name}>
                                <PersonName id={person.userId} name={person.name} />
                            </p>
                            <ul className="flex flex-col gap-1">
                                {person.grants.map((grant) => {
                                    const what = grant.name ?? grant.kind;
                                    return (
                                        <li
                                            key={grant.grantId}
                                            className="flex min-w-0 flex-wrap items-center gap-2"
                                        >
                                            <span
                                                className={cn(
                                                    settingType.hint,
                                                    "min-w-0 flex-[1_1_10rem] truncate"
                                                )}
                                                title={`${what} - ${grant.kind}`}
                                            >
                                                {grant.name ? (
                                                    <>
                                                        <span className="text-foreground">
                                                            {grant.name}
                                                        </span>{" "}
                                                        · {grant.kind}
                                                    </>
                                                ) : (
                                                    grant.kind || t("people.outside.unnamed")
                                                )}
                                            </span>
                                            <Badge variant="neutral">{grant.capability}</Badge>
                                            {grant.href ? (
                                                <a
                                                    href={grant.href}
                                                    className="text-muted-foreground hover:text-foreground inline-flex size-11 items-center justify-center rounded-md sm:size-8"
                                                    aria-label={`${t("people.outside.open")}: ${what}`}
                                                    title={t("people.outside.open")}
                                                >
                                                    <ExternalLink className="size-4 shrink-0" />
                                                </a>
                                            ) : null}
                                            <button
                                                type="button"
                                                className="text-muted-foreground hover:bg-danger-soft hover:text-danger inline-flex size-11 items-center justify-center rounded-md transition-colors sm:size-8"
                                                aria-label={t("people.outside.revokeLabel", {
                                                    name: person.name,
                                                    what
                                                })}
                                                title={t("people.outside.revoke")}
                                                onClick={() => void revoke(person, grant)}
                                            >
                                                <X className="size-4 shrink-0" />
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    </PersonRow>
                ))}
            </CardBody>
        </Card>
    );
}
