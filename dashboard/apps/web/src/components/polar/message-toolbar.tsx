"use client";

/**
 * What one message offers, laid out for the screen it is on.
 *
 * With a pointer: every action in one row that hangs in the space under the
 * message and shows while it is hovered or focused, so nothing is reserved that
 * would read as a hole. With a finger: the last message keeps its few main
 * actions, any other one shows them when tapped, and the rest are in "...".
 */

import { Ellipsis } from "lucide-react";
import { Fragment, useState, type MouseEvent, type ReactNode } from "react";
import {
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger
} from "@polaris/ui";
import type { PolarMark } from "@/lib/polar/answer-feedback";
import { usePhone, useTouchScreen } from "@/components/use-phone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as answerActions from "@/components/polar/polar-answer-actions";
import { PublishSiteAction } from "@/components/polar/sites/publish-site-action";
import { MessageAction, MessageActions } from "@/components/polar/elements/message";

export type ToolbarButton = {
    key: string;
    label: string;
    icon: ReactNode;
    onSelect: () => void;
    /** Stays a button of its own on a touch screen, outside "...". */
    main?: boolean;
    pressed?: boolean;
    pending?: boolean;
};

type RateEntry = {
    key: "rate";
    mark: PolarMark | null;
    onMark: (change: answerActions.MarkChange) => Promise<boolean>;
};

type PublishEntry = { key: "publish"; source: string };

export type ToolbarEntry = ToolbarButton | RateEntry | PublishEntry;

const isRate = (entry: ToolbarEntry): entry is RateEntry => entry.key === "rate";
const isPublish = (entry: ToolbarEntry): entry is PublishEntry => entry.key === "publish";
const isMain = (entry: ToolbarEntry): entry is ToolbarButton => "main" in entry && !!entry.main;

/** Whether this screen is worked by a finger, or is as narrow as a phone. */
export function useCompactActions(): boolean {
    const touch = useTouchScreen();
    const phone = usePhone();
    return touch || phone;
}

/** A tap on a message, not on something inside it, shows or hides its actions. */
export function useTapToReveal(compact: boolean) {
    const [revealed, setRevealed] = useState(false);
    const onClick = (event: MouseEvent<HTMLElement>) => {
        if (!compact) return;
        const target = event.target as Element;
        // A menu or dialog drawn outside the message still bubbles through it.
        if (!event.currentTarget.contains(target)) return;
        if (target.closest("a, button, input, textarea, label, summary, [role=button]")) return;
        if (window.getSelection()?.toString()) return;
        setRevealed((value) => !value);
    };
    return { revealed, onClick };
}

export function MessageToolbar({
    mine,
    compact,
    shown,
    lead,
    entries,
    again,
    meta
}: {
    mine: boolean;
    compact: boolean;
    /** On a touch screen: the last message, or one that was tapped. */
    shown: boolean;
    /** The version switcher, always first. */
    lead?: ReactNode;
    entries: readonly ToolbarEntry[];
    /** Answer again, its own button or menu. */
    again?: ReactNode;
    /** Who answered and what it took. */
    meta?: ReactNode;
}) {
    const t = useTranslations("polar");
    const button = (entry: ToolbarButton) => (
        <MessageAction
            key={entry.key}
            label={entry.label}
            aria-pressed={entry.pressed}
            aria-busy={entry.pending}
            className={cn(entry.pending && "motion-safe:animate-pulse")}
            onClick={entry.onSelect}
        >
            {entry.icon}
        </MessageAction>
    );

    if (!compact) {
        return (
            <MessageActions
                className={cn(
                    "pointer-events-none absolute top-full z-10 w-max max-w-full opacity-0 transition-opacity duration-fast",
                    "focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
                    mine ? "end-0" : "start-0"
                )}
            >
                {lead}
                {entries.map((entry) =>
                    isRate(entry) ? (
                        <answerActions.AnswerMarks
                            key={entry.key}
                            mark={entry.mark}
                            onMark={entry.onMark}
                        />
                    ) : isPublish(entry) ? (
                        <PublishSiteAction key={entry.key} source={entry.source} />
                    ) : (
                        button(entry)
                    )
                )}
                {again}
                {meta ? (
                    <span className="ms-2 min-w-0 truncate text-xs text-foreground-subtle">
                        {meta}
                    </span>
                ) : null}
            </MessageActions>
        );
    }

    if (!shown) return lead ? <MessageActions>{lead}</MessageActions> : null;

    const main = entries.filter(isMain);
    const rest = entries.filter((entry) => !isMain(entry));
    const rate = rest.find(isRate);
    const publish = rest.find(isPublish);

    const menu = (rating: ReactNode, ask: (() => void) | null) => (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <MessageAction label={t("actions.more")}>
                    <Ellipsis />
                </MessageAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent align={mine ? "end" : "start"} className="min-w-52 max-w-72">
                {meta ? (
                    <>
                        <DropdownMenuLabel className="whitespace-normal text-xs font-normal text-muted-foreground">
                            {meta}
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                    </>
                ) : null}
                {rest.map((entry) => {
                    if (isRate(entry))
                        return (
                            <DropdownMenuSub key={entry.key}>
                                <DropdownMenuSubTrigger>{t("actions.rate")}</DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>{rating}</DropdownMenuSubContent>
                            </DropdownMenuSub>
                        );
                    if (isPublish(entry))
                        return (
                            <DropdownMenuItem key={entry.key} onSelect={() => ask?.()}>
                                {t("sites.publishAs")}
                            </DropdownMenuItem>
                        );
                    return (
                        <DropdownMenuItem key={entry.key} onSelect={entry.onSelect}>
                            {entry.icon}
                            {entry.label}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );

    // Their dialogs live outside the menu, which closes before they open.
    const withPublish = (rating: ReactNode) =>
        publish ? (
            <PublishSiteAction source={publish.source}>
                {(ask) => menu(rating, ask)}
            </PublishSiteAction>
        ) : (
            menu(rating, null)
        );

    return (
        <MessageActions>
            {lead}
            {main.map((entry) => (
                <Fragment key={entry.key}>{button(entry)}</Fragment>
            ))}
            {again}
            {rest.length === 0 && !meta ? null : rate ? (
                <answerActions.AnswerMarks mark={rate.mark} onMark={rate.onMark}>
                    {withPublish}
                </answerActions.AnswerMarks>
            ) : (
                withPublish(null)
            )}
        </MessageActions>
    );
}
