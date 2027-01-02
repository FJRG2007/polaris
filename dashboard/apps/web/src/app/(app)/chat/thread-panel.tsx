"use client";

/**
 * A thread, beside the channel rather than inside it.
 *
 * The point of a thread is that a side conversation does not push the main one
 * off the screen, which only works if both are visible at once. A thread that
 * replaced the channel would be a channel with extra steps.
 *
 * One level deep. A reply to a reply joins this same thread, which the service
 * enforces - so there is no second panel, no breadcrumb, and no way to get lost
 * three levels down a conversation nobody can find again.
 *
 * A file dropped anywhere over the thread, not only over its box, stages it there.
 */

import { FileDropOverlay, FileDropSinkProvider, useFileDropArea } from "@/components/file-drop";
import { usePolarDrafts } from "./polar-draft";
import { useComposerEmoji, type SpaceEmojiScope } from "./space-emoji";
import { X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "./actions";
import * as signals from "./chat-signals";
import { sendPoll } from "./send-poll";
import * as outbox from "./outbox";
import { withChanges } from "@/lib/chat/offline/outbox";
import { unlockProofFor } from "./lock-session";
import * as core from "@polaris/core";
import { Composer } from "./composer";
import { useChat, CHAT_SETTINGS_HREF } from "./chat-context";
import { threadDraftKey } from "./drafts";
import { MessageList } from "./message-list";
import { outgoingMessage, unlandedOutgoing, withSending } from "./outgoing-message";
import { useOutgoing } from "./outgoing";
import { notUploadedSaid, sendWithFiles } from "./send-with-files";
import { useMessageDelete } from "./delete-message";
import { useDropExpired } from "./vanish-controls";
import { actionFailureText, runAction } from "@/lib/run-action";
import { useChatPane } from "./use-chat-pane";
import type { PollDraft } from "./poll-dialog";
import { useChatStream } from "./use-chat-stream";
import { PersonCardProvider } from "./person-card";
import { ResizeHandle, cn } from "@polaris/ui";
import { resetPaneLayout } from "./pane-preferences";
import type { ChatMessageView } from "@/lib/chat/messages";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { belowView, handScroll, leftTheEnd, scrollPlace, type ScrollPlace } from "@/lib/scroll-end";
import { MessagesSkeleton } from "./messages-skeleton";
import { knownPeopleOf } from "./known-people";
import { reactedByMe } from "./sealed-reactions";
import { refusalWords } from "./refusal-words";

/**
 * What the thread may be narrowed and widened to.
 *
 * The fallback is the width it has always been drawn at. The floor is where a
 * reply stops being a paragraph and starts being a column of single words; the
 * ceiling is where the conversation it hangs off becomes the narrow one.
 */
const THREAD_PANE = { min: 280, max: 560, fallback: 384 };

export function ThreadPanel({
    fill = false,
    root,
    rules,
    viewerId,
    canPost,
    canModerate,
    roomMentions = true,
    highlightId = null,
    emoji = null,
    translation = core.NO_CHAT_TRANSLATION,
    sealed = false,
    appsOff,
    onClose,
    onChanged
}: {
    /** Takes the whole box it is in, for a conversation embedded elsewhere. */
    fill?: boolean;
    root: ChatMessageView;
    /** The channel's rules, handed down rather than resolved again: a thread is
     *  in the conversation it hangs off and is under the same limits. */
    rules: core.ChatRules;
    viewerId: string;
    canPost: boolean;
    canModerate: boolean;
    /** Whether the reply box offers `@everyone` and `@here` - the channel's
     *  answer, handed down like its rules. */
    roomMentions?: boolean;
    /** A reply to point at, for somebody who arrived from a link to it rather
     *  than by opening the thread. Scrolled to once the thread has drawn. */
    highlightId?: string | null;
    onClose: () => void;
    /** Called after a write, so the channel behind can update the reply count
     *  on the message this thread hangs off. */
    onChanged: () => void;
    /** The space's own emoji, from the conversation the thread hangs off. */
    emoji?: SpaceEmojiScope | null;
    /** This reader's live translation of the conversation, which a thread in
     *  it follows too. */
    translation?: core.ChatTranslationPrefs;
    /** Whether the conversation seals what is sent into it, as the channel
     *  behind asked: what cannot be sealed is not offered in the reply box. */
    sealed?: boolean;
    /** Why Polar and app commands are off here, as the channel behind says. */
    appsOff?: string;
}) {
    const t = useTranslations("chat");
    // Files dropped anywhere over the thread go to its box.
    const fileDrop = useFileDropArea();
    const { may, viewerName } = useChat();
    const composerEmoji = useComposerEmoji(emoji);
    // Held to what the row can spare: a remembered width from a wider window, or
    // a second panel opened beside this one, is how the conversation gets
    // squeezed to nothing.
    const { drawn, ceiling, measure, resize, reset } = useChatPane("thread", THREAD_PANE);
    const [messages, setMessages] = useState<readonly ChatMessageView[] | null>(null);
    // Who @ offers before any search answers: whoever wrote the message this
    // answers and everybody answering it (`knownPeopleOf`).
    const knownPeople = useMemo(
        () => knownPeopleOf({ viewerId, authors: [root, ...(messages ?? [])] }),
        [viewerId, root, messages]
    );
    const [error, setError] = useState("");
    const outgoing = useOutgoing(threadDraftKey(root.id));
    // Replies with files on their way are rows of the thread, under the replies
    // already stored - see `outgoingMessage`.
    // Polar's answers being written in this thread - see `polar-draft.ts`.
    const { rows: drafting, onFrame: onDraftFrame } = usePolarDrafts(
        root.channelId,
        root.id,
        messages
    );
    // Edits, reactions and deletes kept on this device until the server takes them.
    const changes = outbox.useChatChanges(root.channelId);
    const shown = useMemo(() => {
        if (!messages) return null;
        const going = unlandedOutgoing(outgoing, messages).map((one) =>
            outgoingMessage(one, {
                channelId: root.channelId,
                authorId: viewerId,
                authorName: viewerName,
                parentId: root.id
            })
        );
        return withSending(withChanges(messages, changes), going);
    }, [messages, changes, outgoing, root.channelId, root.id, viewerId, viewerName]);
    /** Somebody to drop into the reply being written. The thread has its own box,
     *  so a name mentioned in here belongs in this one rather than in the
     *  channel's - see the composer's `insert`. */
    const [inserting, setInserting] = useState<{ token: number; text: string } | null>(null);

    const load = useCallback(async () => {
        const result = await actions.readThreadAction(root.id, unlockProofFor(root.channelId));
        if (result.error) {
            setError(result.error);
            setMessages([]);
            return;
        }
        setMessages(result.messages ?? []);
    }, [root.id]);

    // Asked the same way the channel asks, Shift included - a reply was taken
    // down on the first click in here, with nothing to say which one.
    const { request: deleteMessage, dialog: deleteDialog } = useMessageDelete({
        setMessages,
        setError,
        leavesTrace: rules.deleteLeavesTrace,
        emoji,
        onDone: async () => {
            await load();
            onChanged();
        }
    });

    useEffect(() => {
        setMessages(null);
        void load();
    }, [load]);

    const follow = useFollowEnd(messages !== null);

    // A reply leaves the thread at its expiry, as it leaves the conversation.
    useDropExpired(messages, setMessages);

    // A thread opened from a link to one of its replies. The panel draws the
    // whole thread, so on a long one the reply somebody followed can be well
    // below the fold - which would look like the link went to the wrong place.
    useEffect(() => {
        if (!highlightId || messages === null) return;
        // The newest reply is shown whole at the bottom rather than centered, so
        // a picture in it that loads afterwards is not cut off below the fold.
        const newest = messages[messages.length - 1]?.id === highlightId;
        document
            .getElementById(`message-${highlightId}`)
            ?.scrollIntoView({ block: newest ? "end" : "center" });
    }, [highlightId, messages]);

    useChatStream(
        useCallback(
            (frame) => {
                onDraftFrame(frame);
                if (frame.kind === "posted" && frame.channels.includes(root.channelId)) void load();
            },
            [root.channelId, load, onDraftFrame]
        ),
        undefined,
        // A reply posted before the stream reached this tab, or during a gap.
        useCallback(() => void load(), [load])
    );

    return (
        // A card opened from a name in the thread writes a mention into the
        // thread's own box, not the channel's.
        <PersonCardProvider
            channelId={root.channelId}
            viewerId={viewerId}
            onMention={(text) =>
                setInserting((current) => ({ token: (current?.token ?? 0) + 1, text }))
            }
        >
            {/* The panel is after the line, so dragging towards it widens it -
                which is what `side` tells the handle. Only where there is a
                conversation beside it: on a phone the thread is the screen. */}
            {!fill && (
                <ResizeHandle
                    axis="x"
                    side="end"
                    size={drawn}
                    min={THREAD_PANE.min}
                    max={ceiling}
                    onChange={resize}
                    onReset={reset}
                    onResetAll={resetPaneLayout}
                    label={t("thread.threadWidth")}
                    className="hidden md:block"
                />
            )}
            <FileDropSinkProvider value={fileDrop.register}>
                <aside
                    ref={measure}
                    {...fileDrop.dropProps}
                    style={{ "--thread-pane": `${drawn}px` } as CSSProperties}
                    className={cn(
                        "relative flex w-full shrink-0 flex-col border-s border-border",
                        fill ? "min-w-0 flex-1" : "md:w-[var(--thread-pane)]"
                    )}
                >
                    <div className="flex h-header shrink-0 items-center justify-between gap-2 border-b border-border px-3">
                        <span className="text-sm font-semibold">{t("thread.thread")}</span>
                        <button
                            type="button"
                            aria-label={t("thread.closeTheThread")}
                            onClick={onClose}
                            className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                            <X className="size-4" />
                        </button>
                    </div>

                    <div
                        ref={follow.scroller}
                        {...follow.reader}
                        className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2"
                    >
                        {shown === null ? (
                            <MessagesSkeleton turns={2} />
                        ) : (
                            <MessageList
                                emoji={emoji}
                                messages={drafting.length ? [...shown, ...drafting] : shown}
                                outgoing={outgoing}
                                liveTranslation={translation}
                                viewerId={viewerId}
                                canPost={canPost}
                                canModerate={canModerate}
                                highlightId={highlightId}
                                // No onReply, onForward or onEdit: a thread is already the
                                // reply, forwarding out of one is done from the channel,
                                // and a message is rewritten in the channel's own
                                // composer. Left off rather than passed as nothing, which
                                // is what drew three controls in here that did nothing at
                                // all when they were pressed.
                                onStar={async (message) => {
                                    await runAction(() => actions.starAction(message.id), setError);
                                    await load();
                                }}
                                onReact={async (messageId, emoji) => {
                                    // Read as drawn, so an emoji in the reader's sealed set is taken back, not sent again.
                                    const mine = reactedByMe(
                                        shown?.find((entry) => entry.id === messageId),
                                        emoji
                                    );
                                    // Kept on this device when Polaris does not answer, drawn as pressed meanwhile.
                                    const result = await outbox.changeMessage(
                                        {
                                            op: "react",
                                            channelId: root.channelId,
                                            messageId,
                                            emoji,
                                            on: !mine
                                        },
                                        setError
                                    );
                                    if (result && "error" in result)
                                        setError(result.error || actionFailureText());
                                    if (!result || !("queued" in result)) await load();
                                }}
                                onMention={(text) =>
                                    setInserting((current) => ({
                                        token: (current?.token ?? 0) + 1,
                                        text
                                    }))
                                }
                                onDelete={deleteMessage}
                            />
                        )}
                    </div>

                    {deleteDialog}
                    {error && (
                        <p role="alert" className="px-3 pb-1 text-xs text-danger">
                            {error}
                        </p>
                    )}

                    <Composer
                        channelId={root.channelId}
                        knownPeople={knownPeople}
                        emoji={composerEmoji}
                        outgoingInConversation
                        onTyping={(kind) => signals.sendTyping(root.channelId, kind)}
                        // Its own, under the message it answers: a half-written reply
                        // to a thread belongs to that thread and not to the channel it
                        // hangs off.
                        draftKey={threadDraftKey(root.id)}
                        roomMentions={roomMentions}
                        rules={rules}
                        insert={inserting}
                        disabled={!canPost}
                        attachable={may.attach}
                        raiseLimitHref={may.settings ? CHAT_SETTINGS_HREF : null}
                        placeholder={t("thread.replyInThisThread")}
                        translateOutgoing={translation.outgoing}
                        sealed={sealed}
                        appsOff={appsOff}
                        // A poll belongs in a thread as readily as anywhere else: a side
                        // conversation is exactly where somebody asks the room to pick
                        // between the two things being argued about.
                        onPoll={async (draft: PollDraft) => {
                            const result = await sendPoll(
                                { channelId: root.channelId, ...draft, parentId: root.id },
                                t("errors.pollNotSent")
                            );
                            if (result.error) return { error: result.error };
                            await load();
                            onChanged();
                            return {};
                        }}
                        // Stored by the server in the clear, which a sealed conversation refuses.
                        onMedia={
                            sealed
                                ? undefined
                                : async (address) => {
                                      await runAction(
                                          () =>
                                              actions.sendMediaAction(
                                                  root.channelId,
                                                  address,
                                                  root.id
                                              ),
                                          setError
                                      );
                                      await load();
                                      onChanged();
                                  }
                        }
                        onSend={async (
                            body,
                            files,
                            sounds,
                            spoilers,
                            kept,
                            report,
                            sent,
                            viewOnce,
                            track
                        ) => {
                            if (files.length > 0 || (kept?.length ?? 0) > 0) {
                                // A reply with files takes the same route a message
                                // does, each file on its own with a ring on it, and
                                // the thread named on it. A refusal is kept in the
                                // composer with a retry, rather than the files gone.
                                const answered = await sendWithFiles({
                                    channelId: root.channelId,
                                    body,
                                    files,
                                    sounds,
                                    spoilers,
                                    fromDrive: kept,
                                    viewOnce,
                                    translation: sent,
                                    report,
                                    track,
                                    fields: { parentId: root.id },
                                    notUploaded: (failed, name) =>
                                        notUploadedSaid(failed, {
                                            noAnswer: t("channelView.fileNoAnswer", { name }),
                                            dropped: t("channelView.fileDropped", { name }),
                                            notSent: t("channelView.fileNotSent", { name })
                                        }),
                                    notSent: t("errors.notSent"),
                                    cannotSeal: t("sealedHere.insecureNotSent")
                                });
                                if (answered !== "sent") return answered;
                            } else {
                                const result = await runAction(
                                    () =>
                                        outbox.sendNow({
                                            channelId: root.channelId,
                                            body,
                                            parentId: root.id,
                                            replyToId: null,
                                            translation: sent
                                        }),
                                    setError
                                );
                                // Refused: said here, never passed over as sent, and the words go back
                                // in the box (`Composer`). A sealed refusal answers an empty sentence,
                                // which is still one. One that threw was said by `runAction`.
                                if (!result) return { error: "" };
                                if (!result.id) {
                                    setError(refusalWords(result.error || t("errors.notSent"), t));
                                    return { error: "" };
                                }
                            }
                            await load();
                            onChanged();
                        }}
                    />
                    <FileDropOverlay over={fileDrop.over} label={t("composer.dropToAttach")} />
                </aside>
            </FileDropSinkProvider>
        </PersonCardProvider>
    );
}

/** How near the end still counts as reading it. */
const AT_END_PX = 48;

/**
 * Keep a reader who is at the end of the thread at the end while it grows - a
 * reply arriving, Polar's answer being written, a picture loading - and leave
 * one who scrolled up where they are. A thread opens where it always did (at
 * its start, or on the reply a link pointed at); a reader is following once they
 * have scrolled to the end, or the whole thread fits and the end is in view.
 */
function useFollowEnd(ready: boolean) {
    const scroller = useRef<HTMLDivElement | null>(null);
    const atEnd = useRef(false);
    const place = useRef<ScrollPlace | null>(null);
    const [hand] = useState(handScroll);
    useEffect(() => {
        const element = scroller.current;
        if (!ready || !element || typeof ResizeObserver === "undefined") return;
        // Read after each change, for the next: a thread that fit was being
        // read to its end. Unknown until the first reading, which only looks.
        let fitting = false;
        const watcher = new ResizeObserver(() => {
            if (atEnd.current || fitting) {
                element.scrollTop = element.scrollHeight;
                atEnd.current = true;
                place.current = scrollPlace(element);
            }
            fitting = element.scrollHeight <= element.clientHeight + AT_END_PX;
        });
        // The box too: a taller composer or a phone's keyboard shrinks it from below.
        watcher.observe(element);
        for (const child of element.children) watcher.observe(child);
        return () => watcher.disconnect();
    }, [ready]);
    const onScroll = useCallback(() => {
        const element = scroller.current;
        if (!element) return;
        const was = place.current;
        const now = scrollPlace(element);
        place.current = now;
        if (!atEnd.current) atEnd.current = belowView(now) <= AT_END_PX;
        else if (leftTheEnd(was, now, AT_END_PX, hand.recent())) atEnd.current = false;
        else if (belowView(now) > AT_END_PX) element.scrollTop = element.scrollHeight;
    }, [hand]);
    return {
        scroller,
        reader: {
            onScroll,
            onWheel: hand.note,
            onTouchMove: hand.note,
            onKeyDown: hand.key,
            onPointerDown: hand.press
        }
    };
}
