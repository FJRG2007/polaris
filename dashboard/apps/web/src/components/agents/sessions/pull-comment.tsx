"use client";

/**
 * One thing said on a session's pull request - a comment, a reply in a thread,
 * a review's words - with its reactions, and editing or deleting it where the
 * host lets this person. A reaction shows at once and is taken back if the host
 * refuses it.
 */

import * as ui from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { changePullCommentAction } from "./actions";
import { TOUCH_TARGET } from "@/components/use-phone";
import { Pencil, SmilePlus, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { HostWords } from "@/components/polar/host-words";
import { useEffect, useState, type ReactNode } from "react";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type * as timelines from "@/lib/agents/session-pr-timeline";
import { REACTIONS, type Reaction } from "@/lib/agents/pull-reactions";

const SMALL = "h-6 px-1.5 text-xs [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11";

/** What a comment's own words are changed with, drawn by the tab. */
export type EditBox = (props: {
    initial: string;
    onCancel: () => void;
    onSubmit: (body: string) => Promise<string | null>;
}) => ReactNode;

export function Who({ author, at }: { author: timelines.TimelineAuthor; at: string }) {
    const t = useTranslations("agents");
    const format = useDisplayFormat();
    return (
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 truncate font-medium text-foreground" title={author.login}>
                {author.login}
            </span>
            {author.bot ? (
                <span className="shrink-0 rounded-sm border border-border px-1 text-[10px]">
                    {t("session.pr.bot")}
                </span>
            ) : null}
            {at ? <span className="shrink-0">{format.dateTime(at)}</span> : null}
        </span>
    );
}

export function Said({
    sessionId,
    comment,
    editBox,
    onChanged
}: {
    sessionId: string;
    comment: timelines.TimelineComment;
    editBox: EditBox;
    onChanged: () => Promise<void>;
}) {
    const t = useTranslations("agents");
    const [confirm, confirmElement] = useConfirm();
    const [editing, setEditing] = useState(false);
    const [picking, setPicking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [reactions, setReactions] = useState(comment.reactions ?? []);
    useEffect(() => setReactions(comment.reactions ?? []), [comment.reactions]);

    const change = async (
        input: { action: "edit"; body: string } | { action: "delete" } | ReactionChange
    ): Promise<string | null> => {
        let failure: string | null = null;
        const result = await runAction(
            () => changePullCommentAction({ sessionId, commentId: comment.id, ...input }),
            (message) => {
                failure = message;
            }
        );
        return result?.error ?? failure;
    };

    const react = async (content: Reaction) => {
        setPicking(false);
        setError(null);
        const before = reactions;
        const mine = before.find((one) => one.content === content)?.mine ?? false;
        setReactions(toggled(before, content));
        const failure = await change({ action: mine ? "unreact" : "react", content });
        if (!failure) return;
        setReactions(before);
        setError(failure);
    };

    const remove = async () => {
        setError(null);
        let failure: string | null = null;
        const sure = await confirm({
            title: t("session.pr.said.delete"),
            description: t("session.pr.said.deleteWhat"),
            confirmLabel: t("session.pr.said.delete"),
            danger: true,
            run: async () => {
                failure = await change({ action: "delete" });
                if (!failure) await onChanged();
            }
        });
        if (sure) setError(failure);
    };

    if (editing)
        return editBox({
            initial: comment.body,
            onCancel: () => setEditing(false),
            onSubmit: async (body) => {
                const failure = await change({ action: "edit", body });
                if (failure) return failure;
                await onChanged();
                setEditing(false);
                return null;
            }
        });

    return (
        <>
            {comment.body ? <HostWords text={comment.body} fold /> : null}
            <div className="flex min-w-0 flex-wrap items-center gap-1">
                {reactions.map((one) => (
                    <button
                        key={one.content}
                        type="button"
                        aria-pressed={one.mine}
                        aria-label={`${t(`session.pr.said.reactions.${one.content}`)}: ${one.count}`}
                        title={t(`session.pr.said.reactions.${one.content}`)}
                        onClick={() => void react(one.content)}
                        className={ui.cn(
                            "inline-flex items-center justify-center gap-1 rounded-full border tabular-nums transition-colors hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                            SMALL,
                            one.mine ? "border-primary bg-primary/10" : "border-border"
                        )}
                    >
                        <span aria-hidden>{REACTIONS[one.content]}</span>
                        {one.count}
                    </button>
                ))}
                {comment.reactions ? (
                    <ui.Popover open={picking} onOpenChange={setPicking}>
                        <ui.PopoverTrigger asChild>
                            <ui.Button
                                variant="ghost"
                                size="icon-sm"
                                className={TOUCH_TARGET}
                                aria-label={t("session.pr.said.react")}
                                title={t("session.pr.said.react")}
                            >
                                <SmilePlus className="size-3.5" aria-hidden />
                            </ui.Button>
                        </ui.PopoverTrigger>
                        <ui.PopoverContent align="start" className="flex w-auto flex-wrap gap-0.5 p-1">
                            {(Object.keys(REACTIONS) as Reaction[]).map((content) => (
                                <button
                                    key={content}
                                    type="button"
                                    aria-label={t(`session.pr.said.reactions.${content}`)}
                                    title={t(`session.pr.said.reactions.${content}`)}
                                    onClick={() => void react(content)}
                                    className="grid size-8 place-items-center rounded-md text-base hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11"
                                >
                                    {REACTIONS[content]}
                                </button>
                            ))}
                        </ui.PopoverContent>
                    </ui.Popover>
                ) : null}
                {comment.canEdit ? (
                    <ui.Button
                        variant="ghost"
                        size="icon-sm"
                        className={TOUCH_TARGET}
                        aria-label={t("session.pr.said.edit")}
                        title={t("session.pr.said.edit")}
                        onClick={() => setEditing(true)}
                    >
                        <Pencil className="size-3.5" aria-hidden />
                    </ui.Button>
                ) : null}
                {comment.canDelete ? (
                    <ui.Button
                        variant="ghost"
                        size="icon-sm"
                        className={TOUCH_TARGET}
                        aria-label={t("session.pr.said.delete")}
                        title={t("session.pr.said.delete")}
                        onClick={() => void remove()}
                    >
                        <Trash2 className="size-3.5" aria-hidden />
                    </ui.Button>
                ) : null}
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {confirmElement}
        </>
    );
}

type ReactionChange = { action: "react" | "unreact"; content: Reaction };

/** The chips once this person's own reaction is put there or taken away. */
function toggled(
    reactions: readonly timelines.TimelineReaction[],
    content: Reaction
): timelines.TimelineReaction[] {
    const known = reactions.find((one) => one.content === content);
    if (!known) return [...reactions, { content, count: 1, mine: true }];
    const count = known.count + (known.mine ? -1 : 1);
    return reactions.flatMap((one) =>
        one !== known ? [one] : count > 0 ? [{ content, count, mine: !known.mine }] : []
    );
}
