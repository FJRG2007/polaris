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
 * They are listed the way the inbox lists them - the sender's face, name,
 * subject and date - twenty at a time, with "Show more" reaching further back.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import * as words from "./filter-words";
import { useEffect, useRef, useState } from "react";
import type { FilterPreview } from "@/lib/mailbox/rules";
import { useDisplayFormat } from "@/components/display-format";
import { SenderFace } from "@/app/(app)/mail/sender-face";
import { previewFilterAction } from "@/app/(app)/mail/actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, settingType, Skeleton } from "@polaris/ui";

/** How long the filter has to stay the same before its matches are asked for. */
const SETTLE_MS = 600;

type Matches =
    | { readonly state: "waiting" }
    | { readonly state: "loading" }
    | {
          readonly state: "done";
          readonly preview: FilterPreview;
          /** Every match named so far, across the pages asked for. */
          readonly shown: FilterPreview["sample"];
          readonly more: "idle" | "loading" | "failed";
      }
    | { readonly state: "failed"; readonly error: string };

export function FilterExplain({
    accountId,
    definition,
    complete,
    lookup,
    onPreview
}: {
    accountId: string;
    definition: core.MailFilterDefinition;
    /** Whether the filter is whole enough to run: every field filled in. */
    complete: boolean;
    lookup: words.FilterLookup;
    /** The first page's count, for the editor's "apply to these" choice; null
     *  while there is none. */
    onPreview?: (preview: FilterPreview | null) => void;
}) {
    const t = useTranslations("mailSettings");
    const [matches, setMatches] = useState<Matches>({ state: "waiting" });
    const asked = useRef(0);
    const key = JSON.stringify(definition.conditions);
    const told = useRef(onPreview);
    told.current = onPreview;
    useEffect(() => {
        told.current?.(matches.state === "done" ? matches.preview : null);
    }, [matches]);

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
                        setMatches({
                            state: "done",
                            preview: answer.preview,
                            shown: answer.preview.sample,
                            more: "idle"
                        });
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

    /** The next page of matches, added under the ones already named. */
    const showMore = () => {
        if (matches.state !== "done" || !matches.preview.next || matches.more === "loading") return;
        const question = asked.current;
        const after = matches.preview.next;
        const conditions = JSON.parse(key) as core.MailFilterDefinition["conditions"];
        setMatches({ ...matches, more: "loading" });
        Promise.resolve()
            .then(() => previewFilterAction(accountId, conditions, after))
            .then((answer) => {
                if (question !== asked.current) return;
                setMatches((current) => {
                    if (current.state !== "done") return current;
                    if (!("preview" in answer) || !answer.preview) return { ...current, more: "failed" };
                    const page = answer.preview;
                    return {
                        ...current,
                        // The count stays the first page's; only where to go on moves.
                        preview: { ...current.preview, next: page.next },
                        shown: [...current.shown, ...page.sample],
                        more: "idle"
                    };
                });
            })
            .catch(() => {
                if (question === asked.current)
                    setMatches((current) => (current.state === "done" ? { ...current, more: "failed" } : current));
            });
    };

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
                    <InboxMatches matches={matches} onMore={showMore} />
                </div>
            </CardBody>
        </Card>
    );
}

function InboxMatches({ matches, onMore }: { matches: Matches; onMore: () => void }) {
    const t = useTranslations("mailSettings");
    const format = useDisplayFormat();
    switch (matches.state) {
        case "waiting":
            return <p className={settingType.hint}>{t("rules.explain.finish")}</p>;
        case "loading":
            return (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-11 w-full" />
                    <Skeleton className="h-11 w-full" />
                </div>
            );
        case "failed":
            return (
                <p role="alert" className={cn(settingType.hint, "text-danger-ink")}>
                    {matches.error || t("rules.explain.unreachable")}
                </p>
            );
        case "done": {
            const { matched, scanned, complete, next } = matches.preview;
            return (
                <div className="flex min-w-0 flex-col gap-2" aria-live="polite">
                    <p className={settingType.hint}>
                        {scanned === 0
                            ? t("rules.explain.emptyInbox")
                            : complete
                              ? t("rules.explain.countAll", { matched, scanned })
                              : t("rules.explain.countNewest", { matched, scanned })}
                    </p>
                    {matches.shown.length > 0 ? (
                        <ul className="flex min-w-0 flex-col gap-0.5">
                            {matches.shown.map((message) => (
                                <li key={message.id} className="min-w-0">
                                    {/* A tab of its own, so the filter being written stays open. */}
                                    <Link
                                        href={`/mail/t/${message.threadId}`}
                                        target="_blank"
                                        rel="noopener"
                                        prefetch={false}
                                        className="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted"
                                    >
                                        <SenderFace
                                            name={message.from?.name ?? ""}
                                            address={message.from?.address ?? ""}
                                            size={28}
                                            className="shrink-0"
                                        />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "flex min-w-0 gap-2 text-muted-foreground"
                                                )}
                                            >
                                                <span
                                                    className="min-w-0 flex-1 truncate font-medium text-foreground"
                                                    title={message.from?.address}
                                                >
                                                    {message.from ? core.addressLabel(message.from) : ""}
                                                </span>
                                                <span className="shrink-0">
                                                    {format.date(new Date(message.sentAt))}
                                                </span>
                                            </span>
                                            <span
                                                className={cn(settingType.body, "truncate")}
                                                title={message.subject}
                                            >
                                                {message.subject || t("rules.explain.noSubject")}
                                            </span>
                                        </span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {next ? (
                        <Button
                            variant="ghost"
                            size="sm"
                            className="self-start"
                            disabled={matches.more === "loading"}
                            onClick={onMore}
                        >
                            {matches.more === "loading"
                                ? t("rules.explain.loadingMore")
                                : t("rules.explain.more")}
                        </Button>
                    ) : null}
                    {matches.more === "failed" ? (
                        <p role="alert" className={cn(settingType.hint, "text-danger-ink")}>
                            {t("rules.explain.unreachable")}
                        </p>
                    ) : null}
                </div>
            );
        }
    }
}
