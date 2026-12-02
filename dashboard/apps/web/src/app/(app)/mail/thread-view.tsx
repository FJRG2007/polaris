"use client";

/**
 * One conversation, read.
 *
 * Every message in it is listed oldest first, collapsed to a line except the
 * newest, which opens by itself - that is what somebody came here for. A
 * collapsed message shows who and when and the first line, which is enough to
 * find the one being looked for without opening five.
 *
 * A body is fetched when it is opened and never before. An envelope is a few
 * hundred bytes and a message with a slide deck in it is forty megabytes, so a
 * conversation of thirty is opened for the cost of the one being read.
 *
 * Nothing here marks anything read on its own. A preview pane that marks
 * everything read as somebody arrows past it is the most complained-about
 * behavior any mail client has ever shipped; opening a message deliberately is
 * what marks it, and the toolbar can always put it back.
 */

import Link from "next/link";
import dynamic from "next/dynamic";
import * as core from "@polaris/core";
import { useMail } from "./mail-shell";
import { MessageBody } from "./message-body";
import { spamReasonText } from "./spam-reason";
import { mailRefusalText } from "@/lib/mailbox/refusal-text";
import * as flying from "@polaris/ui/image-flight";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AddressChip } from "./address-chip";
import { answerSeed, replySeed } from "./answering";
import { leavesTheView, scopeOf } from "./mail-actions";
import { missingFolderRole, refusalOf, refusalOrFailure } from "./refusal";
import { UnsubscribeButton } from "./unsubscribe-button";
import { isViewable } from "@/app/(app)/drive/viewer/kind";
import { saveFile } from "@/components/transfers/move-file";
import type { ViewerTarget } from "@/app/(app)/drive/viewer/types";
import { openableAttachments, positionOf, stepFrom } from "./attachment-steps";

/**
 * The viewer, fetched when a file is actually opened.
 *
 * Never statically, and this is not a nicety: it carries a PDF engine, a
 * spreadsheet parser, a document converter and a slide renderer, and importing
 * it from a screen means all of that is in the bundle for every reader who never
 * opens an attachment. It also reaches `node:crypto` somewhere down that chain,
 * which a client bundle cannot resolve at all - so a static import does not make
 * the page heavy, it makes the build fail. The chat message list learned this
 * first; `viewer/kind` exists so that asking whether a file is openable costs
 * nothing.
 */
const FileViewer = dynamic(
    () => import("@/app/(app)/drive/file-viewer").then((module) => module.FileViewer),
    { ssr: false }
);
import { useBusy } from "./use-busy";
import { Marked, useSearchNeedles } from "./search-marks";
import { searchMatchIds } from "./search-matches";
import { SenderFace } from "./sender-face";
import { readMessage } from "./message-store";
import { DeliveryNote } from "./delivery-note";
import * as outbox from "./outbox";
import { EmojiPicker } from "@/app/(app)/chat/emoji-picker";
import type { MailViewContext } from "./mail-view";
import { keptMessage, peekMessage } from "./message-store";
import type { MailAction } from "@/lib/mailbox/messages";
import type { ThreadPatch } from "./optimistic";
import type { ReadableMessage } from "@/lib/mailbox/reading";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MailMessageView, MailThreadView } from "@/lib/mailbox/views";
import {
    actOnAction,
    applyLabelAction,
    discardDraftAction,
    setConversationStateAction
} from "./actions";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    cn,
    useToast
} from "@polaris/ui";
import {
    ArrowLeft,
    Archive,
    Bell,
    Bug,
    BellOff,
    Bookmark,
    ChevronDown,
    ChevronUp,
    Pin,
    PinOff,
    ListFilter,
    Printer,
    Reply,
    ReplyAll,
    Download,
    Forward,
    Mail,
    MoreHorizontal,
    MoreVertical,
    Paperclip,
    ShieldAlert,
    ShieldCheck,
    Star,
    Tag,
    Trash2,
    Undo2,
    UserRoundX
} from "lucide-react";

export function ThreadView({
    thread,
    messages,
    context,
    markRead,
    readAlready,
    onBack,
    onRead,
    onGone,
    onStayed,
    onChange,
    onBlock
}: {
    thread: MailThreadView;
    messages: MailMessageView[];
    context: MailViewContext;
    /** When an opened message stops being unread - see `mail-prefs`. It was
     *  always the instant it opened, which is wrong for anybody who arrows
     *  through a list with a reading pane: passing over a message is not reading
     *  it, and marking it read is how one is lost. */
    markRead: core.MailMarkRead;
    /** Whether this conversation was already marked read when it was opened -
     *  which is what happens under `open`, from the list, before this pane has
     *  a body to draw. The messages here were fetched beside that mark and can
     *  still say unread, so without being told this pane would ask the mail
     *  server to mark read what is already read, once per open. */
    readAlready?: boolean;
    /** Given when the list is not on screen beside this - reading one message at
     *  a time, or on a phone - because then this is the only way back to it. */
    onBack?: () => void;
    /** Told the moment a message here is marked read, so the row in the list
     *  stops being bold now rather than after the round trip. May answer with
     *  what to call once the server has said yes or no, which is what lets the
     *  list keep the row read over answers asked for before it was. */
    onRead?: () => ((accepted: boolean) => void) | void;
    /** Told when this conversation has been filed or thrown away from here, so
     *  the address stops naming something the server no longer has. May answer
     *  the same way as `onRead`. */
    onGone?: () => ((accepted: boolean) => void) | void;
    /** Put the reader back, for a filing the server refused after this pane had
     *  already stepped out of the way. */
    onStayed?: () => void;
    /** Told the moment an action here changes how the conversation looks - a
     *  star, unread, a pin, a label - so the list and this header both show it
     *  before the server answers. Answered with what to call once it has. */
    onChange?: (change: MailAction | ThreadPatch) => ((accepted: boolean) => void) | void;
    /** Stop somebody writing, from the header of one of their messages. The
     *  list's own menu offers the same thing on a row. */
    onBlock?: (accountId: string, address: string) => void;
}) {
    const { refreshMailbox, reloadLists, openComposer, accounts, accountColor, askFolderRole } =
        useMail();
    const toast = useToast();
    const t = useTranslations("mail");
    const [busy, startBusy] = useBusy();
    const [answering, startAnswering] = useBusy();
    /**
     * The messages that are messages, and the reactions to them.
     *
     * A reaction is a reply on the wire - that is what lets a client that knows
     * nothing of them show the emoji at all - but drawn as one it is a whole
     * card holding one character, between the messages somebody came to read.
     * So one that names a message of the same thread is drawn under it as a
     * chip, the way Gmail draws it, and one whose message is not here stays a
     * card: hiding it would lose it.
     */
    const { listed, reactionsTo } = useMemo(() => {
        const here = new Set(messages.map((message) => message.messageId).filter(Boolean));
        const reactionsTo = new Map<string, MailMessageView[]>();
        const listed: MailMessageView[] = [];
        for (const message of messages) {
            const target = message.inReplyTo;
            if (message.reaction && target && here.has(target)) {
                reactionsTo.set(target, [...(reactionsTo.get(target) ?? []), message]);
            } else {
                listed.push(message);
            }
        }
        return { listed, reactionsTo };
    }, [messages]);
    /** Reactions this tab has sent that the mailbox has not shown back yet. */
    const [reacting, setReacting] = useState<PendingReaction[]>([]);
    const newest = listed.at(-1);
    const needles = useSearchNeedles();
    /**
     * The messages a search found here, oldest first - the ones opened, marked
     * and stepped through, the way Gmail opens a searched conversation on its
     * matches and leaves the rest folded. Named by the list's row when it came
     * from a search; worked out here from what the pane holds when the
     * conversation was opened from a link with a search on it.
     */
    const matchIds = useMemo(
        () => searchMatchIds(listed, thread.matches, needles),
        [listed, thread.matches, needles]
    );
    const firstOpen = useCallback(
        (): string[] =>
            matchIds.length > 0
                ? [...matchIds]
                : listed.at(-1)
                  ? [listed[listed.length - 1]!.id]
                  : [],
        [matchIds, listed]
    );
    const [open, setOpen] = useState<string[]>(firstOpen);
    const [expandAll, setExpandAll] = useState(false);
    const [matchAt, setMatchAt] = useState(0);
    const scroller = useRef<HTMLDivElement | null>(null);
    const self = useMemo(() => accounts.map((account) => account.address), [accounts]);

    // The conversation changed under the pane - a different row was clicked, or
    // a reply arrived. Whatever was open belonged to the old one.
    useEffect(() => {
        setOpen(firstOpen());
        setExpandAll(false);
        setMatchAt(0);
    }, [thread.id, listed.length, matchIds.join(" ")]);

    /** Bring one of the matches into view, opening it if it was folded. */
    const goToMatch = useCallback(
        (index: number, smooth = true) => {
            const id = matchIds[index];
            if (!id) return;
            setMatchAt(index);
            setOpen((held) => (held.includes(id) ? held : [...held, id]));
            requestAnimationFrame(() => {
                const card = scroller.current?.querySelector<HTMLElement>(
                    `[data-message-card="${CSS.escape(id)}"]`
                );
                card?.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
            });
        },
        [matchIds]
    );

    // A searched conversation opens on its first match, not at the top of a
    // thread somebody has to scroll through to find it.
    useEffect(() => {
        if (matchIds.length > 0) goToMatch(0, false);
    }, [thread.id, matchIds.join(" ")]);

    useEffect(() => setReacting([]), [thread.id]);

    /**
     * What the pane actually lists.
     *
     * A conversation of thirty was thirty preview lines stacked on top of each
     * other, which is a wall rather than a thread - the shape of it was
     * unreadable. So the middle is folded away behind one line saying how many
     * are in there, and what stays is the beginning and the end, which is what
     * anybody opening a long thread is looking for.
     */
    const shown = useMemo<Shown[]>(() => {
        if (expandAll || listed.length <= KEPT_OPEN + KEPT_FIRST + 1) {
            return listed.map((message) => ({ kind: "message" as const, message }));
        }
        // The beginning, the end, and whatever a search found in between: a
        // match folded into the middle is a match nobody sees.
        const kept = new Set([
            ...listed.slice(0, KEPT_FIRST).map((message) => message.id),
            ...listed.slice(-KEPT_OPEN).map((message) => message.id),
            ...matchIds
        ]);
        const out: Shown[] = [];
        let folded = 0;
        for (const message of listed) {
            if (kept.has(message.id)) {
                if (folded > 0) out.push({ kind: "gap", count: folded, key: `gap-${message.id}` });
                folded = 0;
                out.push({ kind: "message", message });
            } else {
                folded += 1;
            }
        }
        return out;
    }, [listed, expandAll, matchIds]);

    const act = useCallback(
        (action: MailAction) => {
            const messageIds = messages.map((message) => message.id);
            // Out of the conversation now, before the mail server is asked.
            // Filing a message is a round trip to somebody else's IMAP server,
            // and waiting for it read as a button that had not been pressed -
            // the reader sat inside a message they had just deleted, watching
            // nothing happen. If it is refused, they are put back and told.
            const leaving = leavesTheView(action);
            // Everything else shows now as well: a star that lit only once a
            // mail server had answered read as the press having missed.
            const answered = leaving ? onGone?.() : onChange?.(action);
            startBusy(async () => {
                const outcome = await actOnAction({
                    messageIds,
                    action,
                    scope: scopeOf(action)
                }).catch((caught: unknown) => {
                    console.error("polaris: a mail action failed:", caught);
                    return null;
                });
                if (!outcome) {
                    answered?.(false);
                    if (leaving) onStayed?.();
                    toast.show({ title: t("list.changeFailed") });
                    return;
                }
                const missing = missingFolderRole(outcome);
                if (missing) {
                    // Back where they were, so the question is answered with the
                    // conversation in front of them rather than about a message
                    // they can no longer see.
                    answered?.(false);
                    if (leaving) onStayed?.();
                    askFolderRole(missing, () => act(action));
                    return;
                }
                const said = refusalOf(outcome);
                if (said) {
                    answered?.(false);
                    if (leaving) onStayed?.();
                    toast.show({ title: said });
                    return;
                }
                answered?.(true);
                // Archived, trashed or deleted: this pane was looking at messages
                // the server has now moved out from under it, and it closed
                // before the round trip.
                //
                // The router is left alone here, because closing is already a
                // navigation and a refresh in the same breath is a second fetch
                // racing it - the navigation loses, which is why deleting from
                // inside a conversation used to leave the reader inside it. But
                // the LIST still has to be pulled again: it is fetched by the
                // browser against the narrowing, and dropping `?open=` does not
                // change the narrowing, so without this the message somebody just
                // deleted stayed in the list until they reloaded the page.
                if (leaving) {
                    reloadLists();
                    return;
                }
                refreshMailbox();
            });
        },
        [askFolderRole, messages, onChange, onGone, onStayed, refreshMailbox, reloadLists, t, toast]
    );

    /**
     * Open the composer with the message quoted in it.
     *
     * The quoting happens here rather than at send time, because the point of a
     * quote is that its author can see it, trim it, and write above it - which is
     * what everybody does with a long thread. It needs the plain text, and a
     * collapsed message has none loaded, so it goes through the same action the
     * reading pane uses rather than growing a second path to a body.
     */
    const answer = useCallback(
        (kind: "reply" | "reply-all" | "forward", target?: MailMessageView) => {
            // The newest unless a message's own buttons named one. Guarded here
            // as well as by the early return below: this closure outlives the
            // render that made it, and a conversation whose last message was
            // just moved has none.
            const answered = target ?? newest;
            if (!answered) return;
            startAnswering(async () => {
                const opened = await readMessage(answered.id).catch((caught: unknown) => {
                    toast.show({
                        title:
                            caught instanceof Error && caught.message
                                ? mailRefusalText(t, caught.message)
                                : t("thread.openFailed")
                    });
                    return null;
                });
                if (!opened) return;
                const readable = opened.readable;
                // The plain text, never the HTML: quoting markup into a reply is
                // how a thread turns into unreadable nested tables. A message with
                // no text part quotes nothing, which is honest.
                const body = readable?.text ?? "";
                // The row in the conversation, plus the headers only the opened
                // message carries - see `answer-headers`.
                const message = {
                    ...answered,
                    followupTo: opened.envelope.followupTo,
                    listPost: opened.envelope.listPost
                };
                openComposer(answerSeed(kind, message, self, body));
            });
        },
        [newest, openComposer, self, toast]
    );

    /** Counted on the reply to all the reaction is sent as, the way the queue counts it. */
    const reactable = useCallback(
        (target: MailMessageView) => {
            const seed = replySeed(target, self, true, "");
            return seed.to.length + seed.cc.length <= core.MAIL_REACTION_MOST_RECIPIENTS;
        },
        [self]
    );

    /**
     * React to one message with an emoji.
     *
     * Sent as a reaction in Gmail's format, to everybody a reply to all would
     * reach, through the same queue as any message - so it waits out the
     * reader's undo window, and the note it leaves can take it back. The chip
     * is drawn now and stays until the copy in Sent comes back to replace it.
     */
    const react = useCallback(
        (target: MailMessageView, emoji: string) => {
            const seed = replySeed(target, self, true, "");
            const key = `${target.id}:${emoji}:${Date.now()}`;
            const drop = () => setReacting((held) => held.filter((one) => one.key !== key));
            setReacting((held) => [...held, { key, targetId: target.id, emoji }]);
            void (async () => {
                const outcome = await outbox.queueMessage({
                    accountId: target.accountId,
                    identityId: null,
                    to: seed.to,
                    cc: seed.cc,
                    bcc: [],
                    subject: seed.subject,
                    body: emoji,
                    attachmentIds: [],
                    inReplyToId: target.id,
                    forward: false,
                    sendAt: null,
                    draftId: null,
                    reaction: emoji
                });
                if (outbox.isRefused(outcome)) {
                    drop();
                    toast.show({ title: mailRefusalText(t, outcome.error) });
                    return;
                }
                toast.show({
                    title: t("view.reacted", { emoji }),
                    actions: [
                        {
                            label: t("view.undoReaction"),
                            run: async () => {
                                const undone = await outbox.undoSend(outcome.draftId);
                                if (outbox.isRefused(undone))
                                    return mailRefusalText(t, undone.error);
                                if (!undone.undone) return t("view.reactionGone");
                                await discardDraftAction(outcome.draftId);
                                drop();
                                refreshMailbox();
                                return null;
                            }
                        }
                    ]
                });
                refreshMailbox();
            })();
        },
        [refreshMailbox, self, t, toast]
    );

    /**
     * Do something to one message rather than to the conversation: its own star,
     * marking it unread, throwing just that one away. Answers whether it held,
     * so the card can put its star back when the server said no.
     */
    const actOnOne = useCallback(
        async (target: MailMessageView, action: MailAction): Promise<boolean> => {
            // The last message left is the conversation: thrown away from here
            // it has to leave the pane the way the toolbar's delete does.
            if (leavesTheView(action) && listed.length === 1) {
                act(action);
                return true;
            }
            let outcome: Awaited<ReturnType<typeof actOnAction>> | null = null;
            try {
                outcome = await actOnAction({ messageIds: [target.id], action, scope: "message" });
            } catch {
                outcome = null;
            }
            if (!outcome) {
                toast.show({ title: t("view.messageActFailed") });
                return false;
            }
            const missing = missingFolderRole(outcome);
            if (missing) {
                askFolderRole(missing, () => void actOnOne(target, action));
                return false;
            }
            const said = refusalOf(outcome);
            if (said) {
                toast.show({ title: said });
                return false;
            }
            refreshMailbox();
            return true;
        },
        [act, askFolderRole, listed.length, refreshMailbox, t, toast]
    );

    if (!newest) {
        return (
            <div className="flex flex-1 items-center justify-center p-8">
                <p className="text-[13px] text-foreground-subtle">{t("view.gone")}</p>
            </div>
        );
    }

    const account = accounts.find((one) => one.id === newest.accountId);

    return (
        // `min-w-0` is the width twin of the panes' `min-h-0`. This is a flex item
        // in a row, and a flex item's floor is its content: one subject that does
        // not wrap - the `truncate` heading - made the whole conversation as wide
        // as that line, thousands of pixels, with the Reply buttons and the
        // pane's scrollbar pushed off the right-hand edge of the screen.
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Wrapping, so a narrow pane puts the actions on a line of their
                own: kept beside the subject on a phone, nine buttons left it no
                room at all, and it was printed one letter to a line. */}
            <header className="flex shrink-0 flex-wrap items-start gap-2 border-b border-border px-4 py-3">
                {onBack ? (
                    <Button
                        data-swipe-back
                        variant="ghost"
                        size="icon"
                        aria-label={t("shell.backToList")}
                        title={t("shell.backToList")}
                        onClick={onBack}
                    >
                        <ArrowLeft className="size-4 shrink-0" aria-hidden />
                    </Button>
                ) : null}
                <div className="min-w-0 flex-1 basis-48">
                    {/* The whole subject, wrapped, as every mail client shows the
                        one being read: the list is where it is cut short, and the
                        reading pane is where somebody goes to see the rest. */}
                    <h2 className="break-words text-[17px] font-semibold tracking-tight [overflow-wrap:anywhere]">
                        {thread.subject ? (
                            <Marked text={thread.subject} needles={needles} />
                        ) : (
                            t("noSubject")
                        )}
                    </h2>
                    {accounts.length > 1 && account ? (
                        <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-foreground-subtle">
                            <span
                                className="size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: accountColor(account.id) }}
                                aria-hidden
                            />
                            <span className="truncate" title={account.label || account.address}>
                                {account.label || account.address}
                            </span>
                        </p>
                    ) : null}
                </div>
                <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
                    {/* Answering is offered at the top as well as the bottom.
                        A company's newsletter is a screen and a half of HTML
                        with a footer under it, and having to scroll all of it
                        to find Reply is the thing that makes people answer in
                        another client. Same three actions, same handler; icons
                        here because the words are already at the bottom. */}
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("thread.reply")}
                        title={t("thread.reply")}
                        disabled={answering}
                        onClick={() => answer("reply")}
                    >
                        <Reply className="size-4 shrink-0" aria-hidden />
                    </Button>
                    {newest.to.length + newest.cc.length > 1 ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("thread.replyAll")}
                            title={t("thread.replyAll")}
                            disabled={answering}
                            onClick={() => answer("reply-all")}
                        >
                            <ReplyAll className="size-4 shrink-0" aria-hidden />
                        </Button>
                    ) : null}
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("thread.forward")}
                        title={t("thread.forward")}
                        disabled={answering}
                        onClick={() => answer("forward")}
                    >
                        <Forward className="size-4 shrink-0" aria-hidden />
                    </Button>
                    <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={thread.starred ? t("view.unstar") : t("view.star")}
                        title={thread.starred ? t("view.unstar") : t("view.star")}
                        disabled={busy}
                        onClick={() => act(thread.starred ? "unstar" : "star")}
                    >
                        <Star
                            className={cn(
                                "size-4 shrink-0",
                                thread.starred && "fill-current text-warning"
                            )}
                            aria-hidden
                        />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={thread.important ? t("view.unimportant") : t("view.important")}
                        title={thread.important ? t("view.unimportant") : t("view.important")}
                        disabled={busy}
                        onClick={() => act(thread.important ? "unimportant" : "important")}
                    >
                        <Bookmark
                            className={cn(
                                "size-4 shrink-0",
                                thread.important && "fill-current text-warning"
                            )}
                            aria-hidden
                        />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("view.markUnread")}
                        title={t("view.markUnread")}
                        disabled={busy}
                        onClick={() => act("unread")}
                    >
                        <Mail className="size-4 shrink-0" aria-hidden />
                    </Button>
                    {context.canArchive ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("view.archive")}
                            title={t("view.archive")}
                            disabled={busy}
                            onClick={() => act("archive")}
                        >
                            <Archive className="size-4 shrink-0" aria-hidden />
                        </Button>
                    ) : null}
                    {/* Spam beside Archive, where a reader who has just
                        opened one looks for it; inside the spam folder the same
                        place says it is not, and puts it back in the inbox. */}
                    {context.restorable ? null : context.emptyRole === "junk" ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("list.notJunk")}
                            title={t("list.notJunk")}
                            disabled={busy}
                            onClick={() => act("not-junk")}
                        >
                            <ShieldCheck className="size-4 shrink-0" aria-hidden />
                        </Button>
                    ) : (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("list.junk")}
                            title={t("list.junk")}
                            disabled={busy}
                            onClick={() => act("junk")}
                        >
                            <Bug className="size-4 shrink-0" aria-hidden />
                        </Button>
                    )}
                    <LabelMenu
                        thread={thread}
                        messageIds={messages.map((message) => message.id)}
                        onChange={onChange}
                    />
                    {context.restorable ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("view.restore")}
                            title={t("view.restore")}
                            disabled={busy}
                            onClick={() => act("restore")}
                        >
                            <Undo2 className="size-4 shrink-0" aria-hidden />
                        </Button>
                    ) : null}
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={
                            context.permanentDelete ? t("view.deleteForever") : t("view.trash")
                        }
                        title={context.permanentDelete ? t("view.deleteForever") : t("view.trash")}
                        disabled={busy}
                        onClick={() => act(context.permanentDelete ? "delete" : "trash")}
                    >
                        <Trash2 className="size-4 shrink-0" aria-hidden />
                    </Button>
                    <ConversationMenu
                        thread={thread}
                        messageIds={messages.map((message) => message.id)}
                        sender={messages[0]?.from[0]?.address ?? ""}
                        senderName={messages[0]?.from[0]?.name ?? ""}
                        onChange={onChange}
                    />
                </div>
            </header>

            {matchIds.length > 0 ? (
                <div
                    className="flex min-w-0 items-center gap-2 border-b border-border px-4 py-1.5 text-[12px] text-muted-foreground"
                    data-search-matches=""
                >
                    <span className="min-w-0 flex-1 truncate">
                        {t("searchBox.matchesHere", { count: matchIds.length })}
                    </span>
                    <span className="shrink-0 tabular-nums" aria-live="polite">
                        {t("searchBox.matchOf", { at: matchAt + 1, count: matchIds.length })}
                    </span>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        aria-label={t("searchBox.previousMatch")}
                        title={t("searchBox.previousMatch")}
                        disabled={matchIds.length < 2}
                        onClick={() => goToMatch((matchAt - 1 + matchIds.length) % matchIds.length)}
                    >
                        <ChevronUp className="size-4 shrink-0" aria-hidden />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        aria-label={t("searchBox.nextMatch")}
                        title={t("searchBox.nextMatch")}
                        disabled={matchIds.length < 2}
                        onClick={() => goToMatch((matchAt + 1) % matchIds.length)}
                    >
                        <ChevronDown className="size-4 shrink-0" aria-hidden />
                    </Button>
                </div>
            ) : null}

            <div
                ref={scroller}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
            >
                <ul className="space-y-1.5">
                    {shown.map((entry) =>
                        entry.kind === "gap" ? (
                            <li key={entry.key}>
                                <button
                                    type="button"
                                    className="flex w-full items-center gap-2 rounded-md border border-dashed border-border px-3 py-1.5 text-[12px] text-muted-foreground hover:text-foreground"
                                    onClick={() => setExpandAll(true)}
                                >
                                    <MoreHorizontal className="size-3.5 shrink-0" aria-hidden />
                                    {t("view.earlier", { count: entry.count })}
                                </button>
                            </li>
                        ) : (
                            <MessageCard
                                key={entry.message.id}
                                message={entry.message}
                                matched={matchIds.includes(entry.message.id)}
                                needles={needles}
                                markRead={markRead}
                                readAlready={readAlready}
                                accountId={thread.accountId}
                                onBlock={onBlock}
                                onRead={onRead}
                                reactions={reactionChips(
                                    entry.message,
                                    reactionsTo,
                                    reacting,
                                    self
                                )}
                                answering={answering}
                                onAnswer={(kind) => answer(kind, entry.message)}
                                reactable={reactable(entry.message)}
                                onReact={(emoji) => react(entry.message, emoji)}
                                onAct={(action) => actOnOne(entry.message, action)}
                                open={open.includes(entry.message.id)}
                                onToggle={() =>
                                    setOpen((held) =>
                                        held.includes(entry.message.id)
                                            ? held.filter((id) => id !== entry.message.id)
                                            : [...held, entry.message.id]
                                    )
                                }
                            />
                        )
                    )}
                </ul>

                <div className="mt-4 flex flex-wrap gap-2">
                    <Button
                        variant="secondary"
                        disabled={answering}
                        onClick={() => answer("reply")}
                    >
                        <Reply className="size-4 shrink-0" aria-hidden />
                        {t("thread.reply")}
                    </Button>
                    {newest.to.length + newest.cc.length > 1 ? (
                        <Button
                            variant="secondary"
                            disabled={answering}
                            onClick={() => answer("reply-all")}
                        >
                            <ReplyAll className="size-4 shrink-0" aria-hidden />
                            {t("view.replyAll")}
                        </Button>
                    ) : null}
                    <Button variant="ghost" disabled={answering} onClick={() => answer("forward")}>
                        <Forward className="size-4 shrink-0" aria-hidden />
                        {t("thread.forward")}
                    </Button>
                </div>
            </div>
        </div>
    );
}

/**
 * Where "Filter messages like this" leads: the filters screen, opened on this
 * mailbox with a filter already written from this message - its sender, and a
 * subject of the same shape (see `mailSubjectShape`).
 */
export function filterLikeHref(
    accountId: string,
    sender: string,
    subject: string,
    senderName = ""
): string {
    const query = new URLSearchParams({ account: accountId });
    if (sender) query.set("from", sender);
    if (senderName.trim()) query.set("name", senderName.trim());
    if (subject.trim()) query.set("similar", subject.trim());
    return `/mail/settings/rules?${query.toString()}`;
}

/**
 * What else can be done to the conversation as a whole: pin it to the top, mute
 * it, print it, or filter the ones like it.
 *
 * A menu rather than three more icons, because the header already carries every
 * action somebody takes several times a day and these are the ones taken now and
 * then. Pinning and muting are Polaris' own and never reach the mail server;
 * printing opens a page of its own, drawn on white, which the browser's print
 * dialog opens over.
 */
function ConversationMenu({
    thread,
    messageIds,
    sender,
    senderName,
    onChange
}: {
    thread: MailThreadView;
    messageIds: string[];
    /** Who started it, for the filter written from it. */
    sender: string;
    /** The name they wrote under, which names the filter. */
    senderName: string;
    onChange?: (change: ThreadPatch) => ((accepted: boolean) => void) | void;
}) {
    const { refreshMailbox } = useMail();
    const toast = useToast();
    const t = useTranslations("mail");
    const change = (state: { pinned?: boolean; muted?: boolean }, announce: string) => {
        // Pinned or muted now, and put back if the write is refused.
        const answered = onChange?.(state);
        void (async () => {
            const said = await refusalOrFailure(
                setConversationStateAction({ messageIds, ...state }),
                t("list.changeFailed")
            );
            answered?.(!said);
            if (said) {
                toast.show({ title: said });
                return;
            }
            toast.show({ title: announce });
            refreshMailbox();
        })();
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("view.more")}
                    title={t("view.more")}
                >
                    <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem
                    onSelect={() =>
                        change(
                            { pinned: !thread.pinned },
                            thread.pinned
                                ? t("thread.announce.unpinned")
                                : t("thread.announce.pinned")
                        )
                    }
                >
                    {thread.pinned ? (
                        <PinOff className="size-3.5 shrink-0" aria-hidden />
                    ) : (
                        <Pin className="size-3.5 shrink-0" aria-hidden />
                    )}
                    {thread.pinned ? t("view.unpin") : t("view.pin")}
                </DropdownMenuItem>
                <DropdownMenuItem
                    onSelect={() =>
                        change(
                            { muted: !thread.muted },
                            thread.muted ? t("thread.announce.unmuted") : t("thread.announce.muted")
                        )
                    }
                >
                    {thread.muted ? (
                        <Bell className="size-3.5 shrink-0" aria-hidden />
                    ) : (
                        <BellOff className="size-3.5 shrink-0" aria-hidden />
                    )}
                    {thread.muted ? t("view.unmute") : t("view.mute")}
                </DropdownMenuItem>
                <DropdownMenuItem
                    onSelect={() => window.open(`/mail/print/${thread.id}`, "_blank", "noopener")}
                >
                    <Printer className="size-3.5 shrink-0" aria-hidden />
                    {t("print.print")}
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                    <Link
                        href={filterLikeHref(thread.accountId, sender, thread.subject, senderName)}
                    >
                        <ListFilter className="size-3.5 shrink-0" aria-hidden />
                        {t("view.filterLike")}
                    </Link>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/**
 * Putting a label on a conversation.
 *
 * Applied to every message in it, because "label the conversation" is what
 * somebody means and a label on one message of six is one nobody can find again.
 * The menu says where to make a label when there are none, rather than being an
 * empty menu that reads as broken.
 */
function LabelMenu({
    thread,
    messageIds,
    onChange
}: {
    thread: MailThreadView;
    messageIds: string[];
    onChange?: (change: ThreadPatch) => ((accepted: boolean) => void) | void;
}) {
    const { labels, refreshMailbox } = useMail();
    const toast = useToast();
    const t = useTranslations("mail");
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("view.label")}
                    title={t("view.label")}
                >
                    <Tag className="size-4 shrink-0" aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {labels.length === 0 ? (
                    <DropdownMenuItem asChild>
                        <Link href="/mail/settings/labels">{t("view.firstLabel")}</Link>
                    </DropdownMenuItem>
                ) : (
                    labels.map((label) => (
                        <DropdownMenuItem
                            key={label.id}
                            onSelect={() =>
                                void (async () => {
                                    // On the conversation now, beside the ones
                                    // it already has, and off again on a refusal.
                                    const answered = thread.labels.some(
                                        (one) => one.id === label.id
                                    )
                                        ? undefined
                                        : onChange?.({ labels: [...thread.labels, label] });
                                    const said = await refusalOrFailure(
                                        applyLabelAction({
                                            labelId: label.id,
                                            messageIds,
                                            applied: true
                                        }),
                                        t("list.changeFailed")
                                    );
                                    answered?.(!said);
                                    if (said) {
                                        toast.show({ title: said });
                                        return;
                                    }
                                    toast.show({ title: t("view.labelled", { name: label.name }) });
                                    refreshMailbox();
                                })()
                            }
                        >
                            <Tag
                                className="size-3.5 shrink-0"
                                style={{ color: label.color }}
                                aria-hidden
                            />
                            {label.name}
                        </DropdownMenuItem>
                    ))
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** How many of the newest messages stay on screen when a long conversation is
 *  folded, and how many of the oldest. The last few are what somebody came for;
 *  the first is where the thread started, which is the other thing people look
 *  for. Everything between them is one line. */
const KEPT_OPEN = 3;
const KEPT_FIRST = 1;

/** A reaction this tab sent, drawn before the mailbox has it back. */
interface PendingReaction {
    readonly key: string;
    readonly targetId: string;
    readonly emoji: string;
}

/** One emoji under a message, with everybody who reacted with it. */
interface ReactionChip {
    readonly emoji: string;
    readonly names: readonly string[];
    /** Whether one of them is the reader, from any of their mailboxes. */
    readonly mine: boolean;
}

/**
 * The chips under one message: the reactions the mailbox holds, and the ones
 * this tab sent that have not come back yet - until one from the reader with the
 * same emoji arrives to stand in for it. Grouped by emoji, in the order each
 * emoji was first used, the way every client with reactions draws them.
 */
function reactionChips(
    message: MailMessageView,
    reactionsTo: ReadonlyMap<string, readonly MailMessageView[]>,
    reacting: readonly PendingReaction[],
    self: readonly string[]
): ReactionChip[] {
    const own = new Set(self.map((address) => address.toLowerCase()));
    const chips = new Map<string, { names: string[]; mine: boolean }>();
    const add = (emoji: string, name: string, mine: boolean) => {
        const chip = chips.get(emoji) ?? { names: [], mine: false };
        if (!chip.names.includes(name)) chip.names.push(name);
        chip.mine ||= mine;
        chips.set(emoji, chip);
    };
    for (const reaction of message.messageId ? (reactionsTo.get(message.messageId) ?? []) : []) {
        const sender = reaction.from[0];
        if (!sender || !reaction.reaction) continue;
        add(reaction.reaction, core.addressName(sender), own.has(sender.address.toLowerCase()));
    }
    for (const pending of reacting) {
        if (pending.targetId !== message.id) continue;
        if (chips.get(pending.emoji)?.mine) continue;
        add(pending.emoji, "", true);
    }
    return [...chips].map(([emoji, chip]) => ({
        emoji,
        names: chip.names.filter(Boolean),
        mine: chip.mine
    }));
}

/** A row in the pane: a message, or the fold standing in for the ones between. */
type Shown =
    | { readonly kind: "message"; readonly message: MailMessageView }
    | { readonly kind: "gap"; readonly count: number; readonly key: string };

/** How many of a list are drawn before the rest are folded away. Most messages
 *  have one or two recipients; past three a header stops being a line somebody
 *  reads and becomes something they scroll. */
const SHOWN_RECIPIENTS = 3;

/**
 * One side of the header: who it went to, or who was copied.
 *
 * A row of its own with its own label, rather than one sentence carrying both.
 * As a sentence it read as prose - "to a, b, copy to c" - which is why it needed
 * punctuation between the two halves, and why a long list had nowhere to be
 * folded without the fold landing mid-phrase. Two labeled rows is what every
 * mail client does, and the labels line up in a column so the eye finds the
 * addresses at the same place on both.
 *
 * A component rather than a function of the card, so that each row folds on its
 * own: one flag shared between the two meant opening a long `to` list also
 * unfolded the copy list underneath it. And it folds back, which a count that
 * only ever opened did not - once it was gone there was nothing left to close
 * the row with.
 */
function RecipientRow({
    label,
    people,
    /** What to say where there is nobody, for a list whose emptiness is a fact
     *  about the message rather than something missing from it. */
    empty
}: {
    label: string;
    people: readonly core.MailAddress[];
    empty?: string;
}) {
    const t = useTranslations("mail");
    const [all, setAll] = useState(false);
    const long = people.length > SHOWN_RECIPIENTS;
    const drawn = all || !long ? people : people.slice(0, SHOWN_RECIPIENTS);
    const hidden = people.length - drawn.length;
    return (
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1">
            <span className="w-14 shrink-0 text-foreground-subtle/70">{label}</span>
            {people.length === 0 && empty ? <span>{empty}</span> : null}
            {drawn.map((entry, index) => (
                <AddressChip
                    key={`${entry.address}-${index}`}
                    entry={entry}
                    after={index < drawn.length - 1 ? "," : ""}
                />
            ))}
            {long ? (
                <button
                    type="button"
                    className="shrink-0 rounded underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => setAll((was) => !was)}
                >
                    {all ? t("view.showFewer") : t("view.more2", { count: hidden })}
                </button>
            ) : null}
        </p>
    );
}

function MessageCard({
    message,
    matched,
    needles,
    open,
    markRead,
    readAlready,
    accountId,
    onBlock,
    onToggle,
    onRead,
    reactions,
    answering,
    onAnswer,
    reactable,
    onReact,
    onAct
}: {
    message: MailMessageView;
    /** Whether the search in the address found this message. */
    matched: boolean;
    /** The words to mark in it - only ever used when it matched. */
    needles: readonly string[];
    open: boolean;
    markRead: core.MailMarkRead;
    /** The conversation was marked read on the way in - see `ThreadView`. */
    readAlready?: boolean;
    /** Which mailbox this is in, so an address in the header can be blocked -
     *  a block is a rule and a rule belongs to a mailbox. */
    accountId: string;
    onBlock?: (accountId: string, address: string) => void;
    onToggle: () => void;
    onRead?: () => ((accepted: boolean) => void) | void;
    /** The emoji people reacted to this message with. */
    reactions: readonly ReactionChip[];
    /** Whether a reply is being opened, so its buttons wait for it. */
    answering: boolean;
    onAnswer: (kind: "reply" | "reply-all" | "forward") => void;
    /** Gmail offers no reaction past this many people, and treats one sent to
     *  more as an ordinary reply, so neither does Polaris. */
    reactable: boolean;
    onReact: (emoji: string) => void;
    /** Acts on this message alone; answers whether the server took it. */
    onAct: (action: MailAction) => Promise<boolean>;
}) {
    const format = useDisplayFormat();
    const t = useTranslations("mail");
    const { refreshMailbox } = useMail();
    const [viewing, setViewing] = useState<ViewerTarget | null>(null);
    /** The files the viewer steps through, and where the open one is among them. */
    const openable = useMemo(() => openableAttachments(message.attachments), [message.attachments]);
    /** What somebody attached, as against the pictures the message draws itself. */
    const files = useMemo(
        () => message.attachments.filter((file) => !file.inline),
        [message.attachments]
    );
    const viewingAt = viewing ? positionOf(openable, viewing.path) : -1;
    /**
     * Whether the attachment viewer has been needed yet.
     *
     * It is a large module with stylesheets of its own, and mounting it with
     * every message - closed, waiting - meant the first message of a session
     * could not be drawn until all of that had downloaded: the browser holds a
     * render back for a stylesheet it has been handed. So it mounts the first
     * time a file is opened, and stays mounted after so it can animate shut.
     */
    const [viewerWanted, setViewerWanted] = useState(false);
    useEffect(() => {
        if (viewing) setViewerWanted(true);
    }, [viewing]);
    /**
     * The words, from wherever they are nearest.
     *
     * This tab's own answer draws in the same render the card opens in. Failing
     * that, what the device kept from an earlier visit draws while the request
     * is in the air, and the answer replaces it when it lands - a kept body is
     * the right words, but whether its pictures load and the addresses they load
     * from are the server's to say. Only a message with nothing to show says it
     * could not be opened.
     */
    const [readable, setReadable] = useState<ReadableMessage | null>(
        () => peekMessage(message.id)?.readable ?? null
    );
    const [failed, setFailed] = useState("");
    const asked = useRef(false);
    const mounted = useRef(true);
    /** Whether any words are on screen, so a failed refresh behind them is not
     *  reported as a message that cannot be opened. */
    const showing = useRef(readable !== null);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        if (!open || asked.current) return;
        asked.current = true;
        if (peekMessage(message.id)) return;
        let fresh = false;
        void keptMessage(message.id).then((kept) => {
            if (!kept || fresh || !mounted.current) return;
            showing.current = true;
            setReadable(kept.readable);
        });
        void (async () => {
            try {
                const opened = await readMessage(message.id);
                fresh = true;
                if (!mounted.current) return;
                showing.current = true;
                setFailed("");
                setReadable(opened.readable);
            } catch (caught) {
                // Asked again the next time it is opened, which is what somebody
                // folding and unfolding a message that failed means.
                asked.current = false;
                if (!mounted.current || showing.current) return;
                setFailed(
                    caught instanceof Error && caught.message
                        ? mailRefusalText(t, caught.message)
                        : t("thread.openFailed")
                );
            }
        })();
    }, [open, message.id]);

    /**
     * Opening a message marks it read.
     *
     * The fetch above peeks rather than setting the flag, so this is the
     * deliberate half, and it fires only when a message is actually expanded -
     * which is somebody clicking the conversation or this header. Arrowing past
     * a row in the list expands nothing and marks nothing, which is what a
     * preview pane gets complained about for; the toolbar can always put it back.
     *
     * Guarded by a ref rather than by the flag on the row: the row is a server
     * component's snapshot and does not change until the refresh lands, so
     * reading the flag would fire this again on the way there.
     */
    const marked = useRef(false);
    useEffect(() => {
        if (!open || message.seen || marked.current || readAlready) return;
        // Left to the toolbar, for somebody whose unread list is their to-do
        // list. Nothing here is a promise that it stays unread - marking it read
        // by hand still works - only that opening it does not do it for them.
        if (markRead === "never") return;

        const mark = () => {
            if (marked.current) return;
            marked.current = true;
            // The list stops being bold now. The server is told in the same
            // breath, and the round trip is no longer something anybody watches.
            // Carried on past this pane closing: leaving at once is most of
            // what triaging a mailbox is, and the answer still has to land.
            const answered = onRead?.();
            void (async () => {
                let accepted = false;
                try {
                    const outcome = await actOnAction({ messageIds: [message.id], action: "read" });
                    accepted = !refusalOf(outcome);
                } catch {
                    accepted = false;
                }
                // A server that refused leaves it unread, which is the truth.
                // Nothing is said about it: nobody asked for this, so a failure is
                // not news - and the row goes back to bold with the change taken
                // away. Accepted, the list is read again so it says so itself.
                answered?.(accepted);
                if (accepted) refreshMailbox();
            })();
        };

        if (markRead === "open") {
            mark();
            return;
        }
        // Waited out, and canceled by leaving. Somebody walking down a list with
        // the arrow keys passes over a dozen messages on the way to one, and the
        // wait is the whole difference between passing over and reading.
        const timer = setTimeout(mark, core.MAIL_MARK_READ_DELAY_MS);
        return () => clearTimeout(timer);
    }, [open, markRead, message.id, message.seen, onRead, readAlready, refreshMailbox]);

    const sender = message.from[0];

    /**
     * This message's own star, drawn the moment it is pressed and put back if
     * the server said no. Followed from the row when the mailbox is read again,
     * so a star set in another client shows up here too.
     */
    const [starred, setStarred] = useState(message.flagged);
    useEffect(() => setStarred(message.flagged), [message.flagged]);
    const star = () => {
        const next = !starred;
        setStarred(next);
        void onAct(next ? "star" : "unstar").then((held) => {
            if (!held) setStarred(!next);
        });
    };
    const several = message.to.length + message.cc.length > 1;

    return (
        <li
            className={cn(
                "scroll-mt-2 rounded-md border bg-card",
                matched ? "border-warning-edge" : "border-border"
            )}
            data-message-card={message.id}
            data-search-match={matched ? "" : undefined}
        >
            {/* Collapsed, a message is ONE line - who, a glimpse, when - because
                a conversation is read by scanning down it. It was three lines
                with the whole preview in the middle, so ten messages filled the
                screen and the shape of the thread disappeared. */}
            {/* The header and the message's own actions side by side, rather
                than the actions inside the header: it is a button that folds
                the message, and a button inside a button is not one. */}
            <div className="flex w-full items-start">
                <button
                    type="button"
                    className={cn(
                        "flex min-w-0 flex-1 items-baseline gap-2 px-3 text-start",
                        open ? "items-start py-2" : "py-1.5"
                    )}
                    aria-expanded={open}
                    onClick={onToggle}
                >
                    {/* Who wrote it, before the name is read - the same face the
                    row in the list has, initials and all when there is no
                    picture to be had. */}
                    {sender ? (
                        <SenderFace
                            name={sender.name}
                            address={sender.address}
                            size={open ? 32 : 20}
                            className={open ? undefined : "self-center"}
                        />
                    ) : null}
                    {open ? (
                        // Each person is a chip rather than text: copy under the
                        // pointer, and the rest on the right-click. See
                        // `address-chip`. The div is not a button - it sits inside
                        // one - so the chips stop the click that would collapse the
                        // message when somebody is acting on an address in it.
                        <div
                            className="min-w-0 flex-1"
                            onClick={(event) => event.stopPropagation()}
                            onContextMenu={(event) => event.stopPropagation()}
                            role="presentation"
                        >
                            <div className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-medium text-foreground">
                                {sender ? (
                                    <AddressChip
                                        entry={sender}
                                        accountId={accountId}
                                        onBlock={onBlock}
                                    />
                                ) : (
                                    <span className="truncate">{t("view.nobody")}</span>
                                )}
                            </div>
                            {/* A message delivered with nobody in its To line is a
                            blind copy, which is a fact about it rather than a
                            gap - "to nobody" read as a bug. The comma between two
                            addresses goes to the chip, which is what knows where
                            it actually ends; see `after` in `address-chip`. */}
                            <div className="mt-0.5 flex flex-col gap-0.5 text-[12px] text-foreground-subtle">
                                <RecipientRow
                                    label={t("view.to")}
                                    people={message.to}
                                    empty={t("view.undisclosed")}
                                />
                                {message.cc.length > 0 ? (
                                    <RecipientRow label={t("view.copyTo")} people={message.cc} />
                                ) : null}
                            </div>
                        </div>
                    ) : (
                        <>
                            <span
                                className={cn(
                                    "w-40 shrink-0 truncate text-[13px]",
                                    message.seen
                                        ? "text-muted-foreground"
                                        : "font-semibold text-foreground"
                                )}
                            >
                                {sender ? core.addressName(sender) : t("view.nobody")}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[12px] text-foreground-subtle">
                                {matched ? (
                                    <Marked text={message.snippet} needles={needles} />
                                ) : (
                                    message.snippet
                                )}
                            </span>
                            {/* The files are inside the message, which is folded
                            here - and a thread whose list row has a paperclip
                            and whose messages show none reads as the files
                            having gone missing. */}
                            {files.length > 0 ? (
                                <span
                                    className="flex shrink-0 items-center gap-0.5 ps-2 text-[11px] text-foreground-subtle"
                                    title={files.map((file) => file.name).join(", ")}
                                    aria-label={
                                        files.length === 1
                                            ? t("view.oneAttachment", { name: files[0]!.name })
                                            : t("view.attachments", { count: files.length })
                                    }
                                >
                                    <Paperclip className="size-3.5 shrink-0" aria-hidden />
                                    {files.length > 1 ? files.length : null}
                                </span>
                            ) : null}
                        </>
                    )}
                    <span className="ms-auto shrink-0 ps-2 text-[11px] text-foreground-subtle">
                        {open
                            ? format.dateTime(new Date(message.sentAt))
                            : shortWhen(message.sentAt, format)}
                    </span>
                    <ChevronDown
                        className={cn(
                            "size-4 shrink-0 text-foreground-subtle",
                            open && "rotate-180"
                        )}
                        aria-hidden
                    />
                </button>
                {/* What Gmail puts on every open message: its star, a reaction,
                Reply, and the rest behind a menu - aimed at this message, not
                at the newest one, which is what the conversation's own
                buttons answer. */}
                {open ? (
                    <div className="flex shrink-0 items-center gap-0.5 py-1.5 pe-2">
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={starred ? t("view.unstarMessage") : t("view.starMessage")}
                            title={starred ? t("view.unstarMessage") : t("view.starMessage")}
                            aria-pressed={starred}
                            onClick={star}
                        >
                            <Star
                                className={cn(
                                    "size-4 shrink-0",
                                    starred && "fill-current text-warning"
                                )}
                                aria-hidden
                            />
                        </Button>
                        {reactable ? (
                            <EmojiPicker
                                disabled={false}
                                media={false}
                                label={t("view.react")}
                                triggerClassName="inline-flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                onEmoji={(emoji) => {
                                    // A space's own emoji is a token no other mail
                                    // client could draw, so only a real one is sent.
                                    if (core.isMailReaction(emoji)) onReact(emoji);
                                }}
                            />
                        ) : null}
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("thread.reply")}
                            title={t("thread.reply")}
                            disabled={answering}
                            onClick={() => onAnswer("reply")}
                        >
                            <Reply className="size-4 shrink-0" aria-hidden />
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("view.messageMore")}
                                    title={t("view.messageMore")}
                                >
                                    <MoreVertical className="size-4 shrink-0" aria-hidden />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                    disabled={answering}
                                    onSelect={() => onAnswer("reply")}
                                >
                                    <Reply className="size-3.5 shrink-0" aria-hidden />
                                    {t("thread.reply")}
                                </DropdownMenuItem>
                                {several ? (
                                    <DropdownMenuItem
                                        disabled={answering}
                                        onSelect={() => onAnswer("reply-all")}
                                    >
                                        <ReplyAll className="size-3.5 shrink-0" aria-hidden />
                                        {t("thread.replyAll")}
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuItem
                                    disabled={answering}
                                    onSelect={() => onAnswer("forward")}
                                >
                                    <Forward className="size-3.5 shrink-0" aria-hidden />
                                    {t("thread.forward")}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => void onAct("unread")}>
                                    <Mail className="size-3.5 shrink-0" aria-hidden />
                                    {t("view.markMessageUnread")}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onSelect={() =>
                                        saveFile(
                                            `/api/mail/export?messageId=${encodeURIComponent(message.id)}`,
                                            "message.eml"
                                        )
                                    }
                                >
                                    <Download className="size-3.5 shrink-0" aria-hidden />
                                    {t("view.saveMessage")}
                                </DropdownMenuItem>
                                {sender && onBlock ? (
                                    <DropdownMenuItem
                                        onSelect={() => onBlock(accountId, sender.address)}
                                    >
                                        <UserRoundX className="size-3.5 shrink-0" aria-hidden />
                                        {t("view.blockMessageSender", {
                                            sender: core.addressName(sender)
                                        })}
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    className="text-danger"
                                    onSelect={() => void onAct("trash")}
                                >
                                    <Trash2 className="size-3.5 shrink-0" aria-hidden />
                                    {t("view.trashMessage")}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                ) : null}
            </div>

            {open ? (
                <div className="border-t border-border px-3 py-3">
                    {failed ? (
                        <p className="text-[13px] text-danger">{failed}</p>
                    ) : readable ? (
                        <>
                            {/* What Polaris thought of it, and only when it
                                thought something. A message that arrived
                                without objection says nothing about itself -
                                a badge on every message is a badge nobody
                                reads by the third one.

                                Shown as the reason rather than the number.
                                "40 out of 100" is not something anybody can
                                act on; "a link says bank.example.com and goes
                                to evil.example.ru" is. */}
                            {/* What became of it, for a message this Polaris
                                sent. Above everything else on the message,
                                because "it never arrived" changes what the
                                reader is doing here. */}
                            {message.delivery ? <DeliveryNote delivery={message.delivery} /> : null}
                            {message.spamReason ? (
                                <div className="mb-3 flex items-start gap-1.5 rounded-md border border-warning-edge bg-warning-soft px-3 py-1.5 text-[12px] text-foreground">
                                    <ShieldAlert
                                        className="mt-px size-3.5 shrink-0 text-warning"
                                        aria-hidden
                                    />
                                    <div className="min-w-0">
                                        <p>
                                            {t("view.spam", {
                                                filed: message.folderRole === "junk" ? "yes" : "no",
                                                reason: spamReasonText(t, message.spamReason)
                                            })}
                                        </p>
                                        {/* The rest of the case, and only for a
                                            message that was actually filed
                                            away. A warning somebody can see the
                                            message behind needs one line; a
                                            message that was moved out of the
                                            way without being asked is one where
                                            the reader is deciding whether the
                                            filter was right, and one line is
                                            not enough to decide on. */}
                                        {message.folderRole === "junk" &&
                                        message.spamReasons.length > 1 ? (
                                            <ul className="mt-1 list-disc space-y-0.5 ps-4 text-foreground-subtle">
                                                {message.spamReasons.slice(1).map((said) => (
                                                    <li key={said}>{spamReasonText(t, said)}</li>
                                                ))}
                                            </ul>
                                        ) : null}
                                    </div>
                                </div>
                            ) : null}
                            {/* Gmail's one good idea about mailing lists: the
                                way out at the top, beside who sent it, rather
                                than in six-point gray under a footer nobody
                                scrolls to. What pressing it does depends on
                                what the sender published - see
                                `unsubscribe-button`. */}
                            {readable.unsubscribe && readable.unsubscribeKind ? (
                                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] text-muted-foreground">
                                    <BellOff className="size-3.5 shrink-0" aria-hidden />
                                    <span className="min-w-0 flex-1">
                                        {sender
                                            ? t("view.listFrom", { name: core.addressName(sender) })
                                            : t("view.list")}
                                    </span>
                                    <UnsubscribeButton
                                        size="xs"
                                        target={{
                                            kind: readable.unsubscribeKind,
                                            url: readable.unsubscribe,
                                            source: readable.unsubscribeSource || "header",
                                            sender: sender
                                                ? core.addressName(sender)
                                                : t("view.thisSender"),
                                            messageId: message.id
                                        }}
                                    />
                                </div>
                            ) : null}
                            {readable.wantsReceipt ? (
                                <p className="mb-3 flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-[12px] text-muted-foreground">
                                    <UserRoundX className="size-3.5 shrink-0" aria-hidden />
                                    {t("view.receipt")}
                                </p>
                            ) : null}
                            <MessageBody
                                html={readable.html}
                                text={readable.text}
                                remoteAllowed={readable.remoteAllowed}
                                trackerVendors={readable.trackerVendors}
                                highlight={matched ? needles : undefined}
                            />
                            {files.length > 0 ? (
                                <ul className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
                                    {files.map((file) => (
                                        <li
                                            key={file.id}
                                            className="flex items-center gap-1 rounded-md border border-border pe-1 text-[12px]"
                                        >
                                            {/* Openable ones open. A receipt,
                                                a spreadsheet, a scan - the
                                                reason to attach one is for
                                                somebody to look at it, and
                                                making them save it to a
                                                Downloads folder first is a
                                                step nobody wanted. */}
                                            {isViewable(file.name) ? (
                                                <button
                                                    type="button"
                                                    className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-muted-foreground hover:text-foreground"
                                                    // What a picture grows out of
                                                    // and shrinks back into.
                                                    data-mail-attachment={file.id}
                                                    onClick={() => setViewing(viewerTargetOf(file))}
                                                >
                                                    <Paperclip
                                                        className="size-3.5 shrink-0"
                                                        aria-hidden
                                                    />
                                                    <span
                                                        className="max-w-[16rem] truncate"
                                                        title={file.name}
                                                    >
                                                        {file.name}
                                                    </span>
                                                    <span className="shrink-0 text-foreground-subtle">
                                                        {readableSize(file.size)}
                                                    </span>
                                                </button>
                                            ) : (
                                                <span className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-muted-foreground">
                                                    <Paperclip
                                                        className="size-3.5 shrink-0"
                                                        aria-hidden
                                                    />
                                                    <span
                                                        className="max-w-[16rem] truncate"
                                                        title={file.name}
                                                    >
                                                        {file.name}
                                                    </span>
                                                    <span className="shrink-0 text-foreground-subtle">
                                                        {readableSize(file.size)}
                                                    </span>
                                                </span>
                                            )}
                                            {/* The link is kept so a middle
                                                click and "save link as" still
                                                work; an ordinary press goes
                                                through the shared surface,
                                                which puts it in the corner
                                                with everything else that is
                                                moving - see
                                                `components/transfers`. */}
                                            <a
                                                href={`/api/mail/attachments/${file.id}`}
                                                onClick={(event) => {
                                                    event.preventDefault();
                                                    saveFile(
                                                        `/api/mail/attachments/${file.id}`,
                                                        file.name
                                                    );
                                                }}
                                                className="shrink-0 rounded p-1 text-foreground-subtle hover:text-foreground"
                                                aria-label={t("view.saveNamed", {
                                                    name: file.name
                                                })}
                                                title={t("view.saveNamed", { name: file.name })}
                                                download
                                            >
                                                <Download
                                                    className="size-3.5 shrink-0"
                                                    aria-hidden
                                                />
                                            </a>
                                        </li>
                                    ))}
                                    {/* All of them at once, for the message with
                                        eleven scans on it. Only offered when there
                                        is more than one: an archive of one file is
                                        a file with an extra step. */}
                                    {files.length > 1 ? (
                                        <li className="flex items-center">
                                            <a
                                                href={`/api/mail/zip/${message.id}`}
                                                onClick={(event) => {
                                                    event.preventDefault();
                                                    saveFile(
                                                        `/api/mail/zip/${message.id}`,
                                                        "attachments.zip"
                                                    );
                                                }}
                                                className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] text-muted-foreground hover:bg-card hover:text-foreground"
                                                download
                                            >
                                                <Download
                                                    className="size-3.5 shrink-0"
                                                    aria-hidden
                                                />
                                                {t("view.saveZip")}
                                            </a>
                                        </li>
                                    ) : null}
                                </ul>
                            ) : null}
                            {reactions.length > 0 ? (
                                <ul
                                    className="mt-3 flex flex-wrap gap-1.5"
                                    aria-label={t("view.reactions")}
                                >
                                    {reactions.map((chip) => (
                                        <li key={chip.emoji}>
                                            {/* Pressing someone else's reaction
                                                adds yours, as in every client
                                                with reactions. Yours is already
                                                sent and cannot be unsent once it
                                                has gone, so it is not a button. */}
                                            <button
                                                type="button"
                                                disabled={chip.mine || !reactable}
                                                onClick={() => onReact(chip.emoji)}
                                                title={reactionWho(t, chip)}
                                                aria-label={reactionWho(t, chip)}
                                                className={cn(
                                                    "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[13px] transition-colors",
                                                    chip.mine
                                                        ? "border-primary/60 bg-primary/15 text-foreground"
                                                        : "border-border bg-muted text-muted-foreground hover:border-border-strong"
                                                )}
                                            >
                                                <span aria-hidden>{chip.emoji}</span>
                                                {chip.names.length > 1 ? (
                                                    <span className="text-[11px]">
                                                        {chip.names.length}
                                                    </span>
                                                ) : null}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {/* The message itself, as its server holds it.
                                Not a convenience: a mail client that cannot
                                hand a message back is one nobody should put
                                their correspondence into, and this is the one
                                place somebody is looking at the message they
                                want out. */}
                            <p className="mt-3 text-[12px] text-foreground-subtle">
                                <a
                                    className="inline-flex items-center gap-1 underline"
                                    href={`/api/mail/export?messageId=${encodeURIComponent(message.id)}`}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        saveFile(
                                            `/api/mail/export?messageId=${encodeURIComponent(message.id)}`,
                                            "message.eml"
                                        );
                                    }}
                                    download
                                >
                                    <Download className="size-3 shrink-0" aria-hidden />
                                    {t("view.saveMessage")}
                                </a>
                            </p>
                        </>
                    ) : (
                        <div
                            className="h-24 animate-pulse rounded-md bg-surface"
                            aria-label={t("body.opening")}
                        />
                    )}
                </div>
            ) : null}

            {/* The same viewer Drive opens a file in - PDFs, spreadsheets,
                documents, pictures, code. Written once there and pointed at a
                different source here rather than reimplemented, which is the
                whole reason it takes a `urlFor`. */}
            {viewerWanted ? (
                <FileViewer
                    target={viewing}
                    readOnly
                    urlFor={(target, inline) =>
                        `/api/mail/attachments/${target.path}${inline ? "?inline=1" : ""}`
                    }
                    onOpenChange={(open) => (open ? undefined : setViewing(null))}
                    thumbnailFor={(target) =>
                        flying.thumbnailBy("data-mail-attachment", target.path)
                    }
                    steps={
                        viewing && viewingAt !== -1
                            ? {
                                  index: viewingAt,
                                  count: openable.length,
                                  onStep: (by) => {
                                      const next = stepFrom(openable, viewing.path, by);
                                      if (next) setViewing(viewerTargetOf(next));
                                  }
                              }
                            : undefined
                    }
                />
            ) : null}
        </li>
    );
}

/** Who reacted with one emoji, in words: the names when there are any, "You"
 *  for the reader's own reaction still on its way. */
function reactionWho(t: ReturnType<typeof useTranslations>, chip: ReactionChip): string {
    const names = chip.names.length > 0 ? chip.names.join(", ") : t("view.you");
    return t("view.reactedBy", { emoji: chip.emoji, names });
}

/** An attachment, as the viewer addresses it: by id, which `urlFor` turns into
 *  the address its bytes are served from. */
function viewerTargetOf(file: { id: string; name: string; size: number }): ViewerTarget {
    return { path: file.id, name: file.name, size: String(file.size) };
}

/** The date beside a collapsed message: the time if it arrived today, the date
 *  otherwise. Short, because it sits at the end of a one-line row. */
function shortWhen(iso: string, format: ReturnType<typeof useDisplayFormat>): string {
    const when = new Date(iso);
    return when.toDateString() === new Date().toDateString()
        ? format.time(when)
        : format.date(when);
}

/** A file size somebody can read. Not a locale format: the units are the same
 *  everywhere and the number is deliberately coarse. */
function readableSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
