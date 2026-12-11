"use client";

/**
 * What a message used to say.
 *
 * "(edited)" on its own asks the room to take the change on trust, which is
 * fine between two people and not fine in a channel somebody is going to quote
 * later. So the marker opens: the text as it stands now, then every version
 * before it, newest first.
 *
 * Anybody who can read the message can read this. The history is about a message
 * already in front of them, and one only the author could open would answer
 * nothing.
 *
 * An instance can turn the whole thing off, and then this says so rather than
 * showing an empty list - "no earlier versions are kept here" and "this was
 * edited once and we lost it" are very different sentences.
 *
 * A sealed message's earlier versions come sealed as they were stored, and are
 * opened on this device the way the message is (docs/chat-e2ee-mls.md).
 *
 * A message can be edited without limit, so the history is read a page at a
 * time as it is scrolled, each page opened as it arrives, and only the rows in
 * view are drawn: a million versions cost what thirty do until somebody scrolls
 * through them.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { History, Loader2 } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import type { ChatMessageView } from "@/lib/chat/messages";
import type { ChatEditHistory, ChatMessageVersion } from "@/lib/chat/messages";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import { RichText } from "@/components/rich-text/rich-text";
import type { CustomEmojiSet } from "@/components/rich-text/custom-emoji";
import { useDisplayFormat } from "@/components/display-format";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Skeleton
} from "@polaris/ui";
import * as polls from "./chat-reads";
import { unlockProofFor } from "./lock-session";

/** A version as drawn: a sealed one that did not open on this device is marked so. */
type ShownVersion = ChatMessageVersion & { readonly unopened?: boolean };
type ShownHistory = Omit<ChatEditHistory, "versions"> & { readonly versions: readonly ShownVersion[] };

/** One row of the list: the current text, an earlier version, or what closes it. */
type Row =
    | { readonly kind: "now" }
    | { readonly kind: "version"; readonly version: ShownVersion }
    | { readonly kind: "loading" }
    | { readonly kind: "failed" }
    | { readonly kind: "empty" };

/** A page as it reached the dialog: opened, refused (an empty reason is the
 *  generic one), or null once the dialog moved on. */
type PageResult = { readonly shown: ShownHistory } | { readonly error: string } | null;

/** A first guess at a row's height; each is measured once drawn. */
const ROW_GUESS = 76;
/** How close to the last row the next page is asked for. */
const END_SLACK = 3;

/** A page of a sealed message's earlier versions, opened on this device; a plain page is returned as it came. */
export async function openedHistory(channelId: string, messageId: string, history: ChatEditHistory): Promise<ShownHistory> {
    const sealed = history.versions.flatMap((version) => (version.sealed ? [version.sealed] : []));
    if (!sealed.length) return history;
    const opened = await sealedChat.openSealedVersions(channelId, messageId, sealed).catch((caught: unknown) => {
        console.warn("polaris: earlier versions could not be opened here:", caught);
        return sealed.map(() => null);
    });
    let next = 0;
    return {
        ...history,
        versions: history.versions.map((version) => {
            if (!version.sealed) return version;
            const content = opened[next++];
            return content ? { ...version, body: content.body } : { ...version, unopened: true };
        })
    };
}

export function EditHistoryDialog({
    message,
    onOpenChange,
    emoji = null
}: {
    /** The message whose history to show. Null closes it - one prop rather than
     *  a boolean beside it, so the two cannot disagree. */
    message: ChatMessageView | null;
    onOpenChange: (open: boolean) => void;
    /** The space's own emoji, drawn the way the message itself draws them. */
    emoji?: CustomEmojiSet | null;
}) {
    const t = useTranslations("chat");
    const format = useDisplayFormat();
    const [history, setHistory] = useState<ShownHistory | null>(null);
    /** Why the first page did not arrive; empty for the generic reason, null for none. */
    const [error, setError] = useState<string | null>(null);
    /** A later page on its way, or why the last one did not arrive (as `error`). */
    const [more, setMore] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
    /** Cancels whatever this opening of the dialog still has in flight. */
    const inFlight = useRef<AbortController | null>(null);
    /** Held beside the state so two scroll ticks in one frame ask once. */
    const asking = useRef(false);

    /** One page, opened on this device - each page as it comes, never the whole history up front. */
    const readPage = useCallback(
        async (target: ChatMessageView, cursor: string | null, signal: AbortSignal): Promise<PageResult> => {
            const result = await polls.editHistory(target.id, unlockProofFor(target.channelId), signal, cursor);
            if (signal.aborted) return null;
            if (result.error || !result.history) return { error: result.error ?? "" };
            const shown = await openedHistory(target.channelId, target.id, result.history);
            return signal.aborted ? null : { shown };
        },
        []
    );

    // Fetched when it opens rather than with the message: a channel of two
    // hundred messages would otherwise carry two hundred histories nobody asked
    // for. Closing it cancels whatever is still on its way.
    useEffect(() => {
        setHistory(null);
        setError(null);
        setMore({ loading: false, error: null });
        asking.current = false;
        if (!message) return;
        const controller = new AbortController();
        inFlight.current = controller;
        readPage(message, null, controller.signal)
            .then((page) => {
                if (!page) return;
                if ("error" in page) return setError(page.error);
                setHistory(page.shown);
            })
            .catch(() => {
                if (!controller.signal.aborted) setError("");
            });
        return () => {
            controller.abort();
            if (inFlight.current === controller) inFlight.current = null;
        };
    }, [message, readPage]);

    const loadMore = useCallback(() => {
        const controller = inFlight.current;
        if (!message || !controller || !history?.nextCursor || asking.current) return;
        asking.current = true;
        setMore({ loading: true, error: null });
        const settle = (next: { loading: boolean; error: string | null }) => {
            asking.current = false;
            setMore(next);
        };
        readPage(message, history.nextCursor, controller.signal)
            .then((page) => {
                if (!page) return;
                if ("error" in page) return settle({ loading: false, error: page.error });
                setHistory((current) =>
                    current && {
                        ...current,
                        versions: [...current.versions, ...page.shown.versions],
                        nextCursor: page.shown.nextCursor
                    }
                );
                settle({ loading: false, error: null });
            })
            .catch(() => {
                if (!controller.signal.aborted) settle({ loading: false, error: "" });
            });
    }, [message, history, readPage]);

    const rows: Row[] = history
        ? [
              { kind: "now" },
              ...history.versions.map((version) => ({ kind: "version" as const, version })),
              ...(more.loading
                  ? [{ kind: "loading" as const }]
                  : more.error !== null
                    ? [{ kind: "failed" as const }]
                    : history.versions.length === 0 && !history.nextCursor
                      ? [{ kind: "empty" as const }]
                      : [])
          ]
        : [];

    const scroller = useRef<HTMLDivElement>(null);
    const list = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scroller.current,
        estimateSize: () => ROW_GUESS,
        getItemKey: (index) => {
            const row = rows[index];
            return row?.kind === "version" ? row.version.id : (row?.kind ?? index);
        },
        overscan: 4
    });
    // The next page is asked for when the drawn window reaches the last rows,
    // so a long history loads as it is scrolled and never all at once. A page
    // that failed waits for its button rather than being asked for again.
    const lastDrawn = list.getVirtualItems().at(-1)?.index ?? -1;
    useEffect(() => {
        if (rows.length > 0 && lastDrawn >= rows.length - END_SLACK && more.error === null) loadMore();
    }, [lastDrawn, rows.length, more.error, loadMore]);

    const draw = (row: Row) => {
        switch (row.kind) {
            case "now":
                return (
                    <div className="rounded-md border border-border-strong bg-card p-3">
                        <p className="mb-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
                            {t("editHistory.now")}
                        </p>
                        <div className="text-sm">
                            <RichText
                                value={message?.body ?? ""}
                                customEmoji={emoji}
                                flaggedLinks={message?.flaggedLinks}
                            />
                        </div>
                    </div>
                );
            case "version":
                return (
                    <div className="rounded-md border border-border bg-muted/40 p-3">
                        <p
                            className="mb-1 text-[0.6875rem] text-muted-foreground"
                            title={format.dateTime(row.version.replacedAt)}
                        >
                            {t.rich("editHistory.until", {
                                time: () => <RelativeTime key="time" iso={row.version.replacedAt} />
                            })}
                        </p>
                        <div className="text-sm text-muted-foreground">
                            {row.version.unopened ? (
                                <p className="italic">{t("editHistory.notOpenedHere")}</p>
                            ) : (
                                <RichText
                                    value={row.version.body}
                                    customEmoji={emoji}
                                    flaggedLinks={message?.flaggedLinks}
                                />
                            )}
                        </div>
                    </div>
                );
            case "loading":
                // Shaped like the version it stands in for.
                return (
                    <div
                        className="rounded-md border border-border bg-muted/40 p-3"
                        aria-hidden="true"
                        data-testid="edit-history-loading"
                    >
                        <Skeleton className="mb-2 h-3 w-24" />
                        <Skeleton className="h-4 w-3/4" />
                    </div>
                );
            case "failed":
                return (
                    <div role="alert" className="flex items-center gap-2 px-1 text-sm text-danger">
                        <span className="min-w-0 flex-1">{more.error || t("editHistory.couldNotRead")}</span>
                        <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={loadMore}>
                            {t("editHistory.tryAgain")}
                        </Button>
                    </div>
                );
            case "empty":
                return (
                    <div className="flex items-start gap-2 px-1 text-sm text-muted-foreground">
                        <History className="mt-0.5 size-4 shrink-0" />
                        {history?.kept
                            ? t("editHistory.nothingEarlierWasRecordedFor")
                            : t("editHistory.earlierVersionsAreNotKept")}
                    </div>
                );
        }
    };

    return (
        <Dialog open={message !== null} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("editHistory.editHistory")}</DialogTitle>
                    <DialogDescription>
                        {t("editHistory.whatThisMessageSaidBefore")}
                    </DialogDescription>
                </DialogHeader>

                {error !== null ? (
                    <p role="alert" className="text-sm text-danger">
                        {error || t("editHistory.couldNotRead")}
                    </p>
                ) : !history ? (
                    <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" />
                        {t("editHistory.readingItBack")}
                    </p>
                ) : (
                    <div
                        ref={scroller}
                        className="max-h-80 overflow-y-auto overscroll-contain"
                        data-testid="edit-history-scroller"
                    >
                        <ol
                            className="relative"
                            style={{ height: list.getTotalSize() }}
                            aria-busy={more.loading || undefined}
                        >
                            {list.getVirtualItems().map((item) => {
                                const row = rows[item.index] as Row;
                                return (
                                    <li
                                        key={item.key}
                                        data-index={item.index}
                                        ref={list.measureElement}
                                        // The gap the list used to have between rows, carried by
                                        // each row but the last so the end lines up as before.
                                        className={`absolute inset-x-0 top-0${item.index < rows.length - 1 ? " pb-3" : ""}`}
                                        style={{ transform: `translateY(${item.start}px)` }}
                                    >
                                        {draw(row)}
                                    </li>
                                );
                            })}
                        </ol>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
