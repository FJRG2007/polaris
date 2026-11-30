"use client";

/**
 * The panel beside the filter editor: what the filter says, in one sentence,
 * and which mail already in the inbox it would catch - kept in view while the
 * form is changed, the way the game servers' side panel keeps its preview
 * beside its settings.
 *
 * The matches are asked for once the filter has stopped changing for a moment
 * and only while it is complete, and an answer that arrives after a newer
 * question is dropped, so the panel never shows what an older draft matched.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import * as words from "./filter-words";
import { useEffect, useRef, useState } from "react";
import type { FilterPreview } from "@/lib/mailbox/rules";
import { useDisplayFormat } from "@/components/display-format";
import { previewFilterAction } from "@/app/(app)/mail/actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Card, CardBody, cn, settingType, Skeleton } from "@polaris/ui";

/** How long the filter has to stay the same before its matches are asked for. */
const SETTLE_MS = 600;

type Matches =
    | { readonly state: "waiting" }
    | { readonly state: "loading" }
    | { readonly state: "done"; readonly preview: FilterPreview }
    | { readonly state: "failed"; readonly error: string };

export function FilterExplain({
    accountId,
    definition,
    complete,
    lookup
}: {
    accountId: string;
    definition: core.MailFilterDefinition;
    /** Whether the filter is whole enough to run: every field filled in. */
    complete: boolean;
    lookup: words.FilterLookup;
}) {
    const t = useTranslations("mailSettings");
    const [matches, setMatches] = useState<Matches>({ state: "waiting" });
    const asked = useRef(0);
    const key = JSON.stringify(definition.conditions);

    useEffect(() => {
        const question = ++asked.current;
        if (!complete) {
            setMatches({ state: "waiting" });
            return;
        }
        // The last answer stays up while the next is asked for, so the panel does
        // not flicker on every key.
        setMatches((current) => (current.state === "done" ? current : { state: "loading" }));
        // Only the conditions decide what matches; a step changed asks nothing.
        const conditions = JSON.parse(key) as core.MailFilterDefinition["conditions"];
        const timer = setTimeout(() => {
            // Through a promise, so even a call that throws lands in the catch.
            Promise.resolve()
                .then(() => previewFilterAction(accountId, conditions))
                .then((answer) => {
                    if (question !== asked.current) return;
                    if ("preview" in answer && answer.preview)
                        setMatches({ state: "done", preview: answer.preview });
                    else
                        setMatches({
                            state: "failed",
                            error: "error" in answer && answer.error ? answer.error : ""
                        });
                })
                .catch(() => {
                    if (question === asked.current)
                        setMatches({ state: "failed", error: t("rules.explain.unreachable") });
                });
        }, SETTLE_MS);
        return () => clearTimeout(timer);
    }, [accountId, key, complete, t]);

    const hasConditions = definition.conditions.groups.some((group) => group.items.length > 0);

    return (
        <Card className="min-w-0 shrink-0">
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <p className={cn(settingType.title, "font-medium")}>{t("rules.explain.title")}</p>
                    <p
                        className={cn(
                            settingType.body,
                            "min-w-0 break-words [overflow-wrap:anywhere]"
                        )}
                    >
                        {hasConditions
                            ? words.describeFilter(definition, lookup, t)
                            : t("rules.explain.noConditions")}
                    </p>
                    <p className={settingType.hint}>{t("rules.explain.when")}</p>
                </div>
                <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
                    <p className={cn(settingType.title, "font-medium")}>{t("rules.explain.inbox")}</p>
                    <InboxMatches matches={matches} />
                </div>
            </CardBody>
        </Card>
    );
}

function InboxMatches({ matches }: { matches: Matches }) {
    const t = useTranslations("mailSettings");
    const format = useDisplayFormat();
    switch (matches.state) {
        case "waiting":
            return <p className={settingType.hint}>{t("rules.explain.finish")}</p>;
        case "loading":
            return (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                </div>
            );
        case "failed":
            return (
                <p role="alert" className={cn(settingType.hint, "text-danger-ink")}>
                    {matches.error || t("rules.explain.unreachable")}
                </p>
            );
        case "done": {
            const { matched, scanned, complete, sample } = matches.preview;
            return (
                <div className="flex min-w-0 flex-col gap-2" aria-live="polite">
                    <p className={settingType.hint}>
                        {scanned === 0
                            ? t("rules.explain.emptyInbox")
                            : complete
                              ? t("rules.explain.countAll", { matched, scanned })
                              : t("rules.explain.countNewest", { matched, scanned })}
                    </p>
                    {sample.length > 0 ? (
                        <ul className="flex min-w-0 flex-col gap-1">
                            {sample.map((message) => (
                                <li key={message.id} className="min-w-0">
                                    {/* A tab of its own, so the filter being written stays open. */}
                                    <Link
                                        href={`/mail/t/${message.threadId}`}
                                        target="_blank"
                                        rel="noopener"
                                        className="flex min-w-0 flex-col rounded-md px-2 py-1.5 hover:bg-muted"
                                    >
                                        <span
                                            className={cn(settingType.body, "truncate")}
                                            title={message.subject}
                                        >
                                            {message.subject || t("rules.explain.noSubject")}
                                        </span>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "flex min-w-0 gap-2 text-muted-foreground"
                                            )}
                                        >
                                            <span
                                                className="min-w-0 flex-1 truncate"
                                                title={message.from?.address}
                                            >
                                                {message.from
                                                    ? core.addressLabel(message.from)
                                                    : ""}
                                            </span>
                                            <span className="shrink-0">
                                                {format.date(new Date(message.sentAt))}
                                            </span>
                                        </span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            );
        }
    }
}
