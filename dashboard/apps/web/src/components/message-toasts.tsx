"use client";

/**
 * A message arriving while you are somewhere else.
 *
 * Mounted by the dashboard shell rather than by Chat, for the same reason the
 * incoming-call card is: somebody reading a task board or a log has no way of
 * knowing anybody said anything, and "open Chat and look" is not a notification.
 *
 * It goes nowhere near the notification bell. That is a record - a list somebody
 * clears and expects to persist - and a chat message is not one. Fifty messages
 * in an afternoon would bury the four notifications that mattered, which is
 * exactly what people mean when they turn notifications off.
 *
 * What arrives on the wire is a channel id and nothing else, by design, so the
 * words - and the picture of what was sent, when there is one - are fetched
 * afterwards through the same access check that draws the conversation. Muted
 * conversations never come back from it.
 *
 * One note per conversation, replaced rather than stacked: ten messages in one
 * room is one note that keeps changing, which is what every messenger does and
 * what stops a busy channel from filling the screen. It is drawn as a phone draws
 * a conversation's notice (`conversation` on the toast): who and where, the last
 * few lines said there, and how many messages it stands for.
 *
 * Either can be answered where it is (`replyFromNoticeAction`): the conversation
 * is read up to the message announced and the answer goes to it, so the note,
 * the notice and the unread count go the way they do on every messenger. A card
 * being answered stays through that read, so it can say whether the answer went.
 * Either can also just be marked read, the other button a messenger's notice
 * has: the notice's own, pressed on the card, in the desktop app, or in a
 * browser whose service worker runs - which hears it even with no tab open.
 *
 * The conversation open in this tab is only exempt while somebody is attending to
 * the tab. Left open behind another window, it is announced like any other - see
 * `lib/chat/message-alert` for the whole decision.
 */

import * as core from "@polaris/core";
import { BellOff, CheckCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { avatarUrl } from "@/lib/avatar-url";
import { usePathname } from "next/navigation";
import { playCallSound } from "@/lib/call-sounds";
import { useToast, type Toast, type ToastLine } from "@polaris/ui";
import { claimForDevice } from "@/lib/device-once";
import { useCallback, useEffect, useRef } from "react";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import type { MessageToast } from "@/lib/chat/toasts";
import { ToastPicture } from "@/components/toast-picture";
import { useSessionScope } from "@/components/session-scope";
import { useDoNotDisturb } from "@/components/do-not-disturb";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    messageToastsAction,
    replyFromNoticeAction,
    setMutedAction
} from "@/app/(app)/chat/actions";
import { useChatStream } from "@/app/(app)/chat/use-chat-stream";
import {
    actOnUnclaimedNotices,
    answerUnclaimedReplies,
    closeDesktopNotice,
    notifyDesktop,
    runNoticeAction,
    tabIsWatched,
    type NoticeAction
} from "@/lib/desktop-notify";
import { noticeAllowed } from "@/lib/notifications/browser-notices";
import { notificationSoundEnabled } from "@/lib/notification-sound";
import { noteSounderKind } from "@/lib/notifications/sounding-client";
import {
    arrivalAlert,
    markSeenOnDevice,
    seenOnDevice,
    showsConversation
} from "@/lib/chat/message-alert";

/** How long the words wait for more of them before being fetched. A burst of
 *  five messages is one request, not five. */
const SETTLE_MS = 400;

/** How many lines a conversation's note keeps; it draws the last few. */
const KEPT_LINES = 3;

/** The tag of the notice announcing a conversation. */
const TAG = "message:";

type Translate = NamespaceTranslator<"components">;

/** "Mark as read" on a message's notice: the conversation read up to it. */
function markReadAction(t: Translate, channelId: string, messageId: string): NoticeAction {
    return {
        id: "read",
        text: t("messageToasts.markRead"),
        request: {
            url: `/api/chat/channels/${encodeURIComponent(channelId)}/read`,
            body: { messageId }
        }
    };
}

/** As many characters of an opened message as a notice shows (as `toasts.ts` cuts a plain one). */
const EXCERPT = 90;

/** Conversations whose notices were sealed messages: an answer to one is sealed too. */
const sealedChannels = new Set<string>();

/**
 * Sealed messages' words, opened on this device - the server never had them
 * (docs/chat-e2ee-mls.md). One behind the reader's chat lock stays as the
 * server redacted it, and one that does not open reads `unopened` (the
 * reader's "New message", as Signal's "Name only" notices do) when given, else
 * the server's general line.
 *
 * Exported for its test (test/chat/e2ee/sealed-toasts.test.ts).
 */
export async function withOpenedWords(
    viewerId: string,
    toasts: readonly MessageToast[],
    unopened?: string
): Promise<readonly MessageToast[]> {
    if (!viewerId || !toasts.some((one) => one.sealed)) return toasts;
    // Only a sealed row says sealed chat is on, so this is where the shell turns it on for the account.
    sealedChat.configureSealedChat(viewerId);
    return Promise.all(
        toasts.map(async (one) => {
            if (!one.sealed) return one;
            sealedChannels.add(one.channelId);
            if (one.locked) return one;
            const opened = await sealedChat
                .openSealed(one.channelId, [one.messageId])
                .catch(() => null);
            const words = plainExcerpt(opened?.get(one.messageId)?.body ?? "", EXCERPT);
            if (words) return { ...one, excerpt: words };
            return unopened ? { ...one, excerpt: unopened } : one;
        })
    );
}

/** Answer a sealed conversation sealed, never in the clear, then read it up to the notice. */
async function answerSealed(
    t: Translate,
    channelId: string,
    messageId: string | undefined,
    text: string
): Promise<string | null> {
    try {
        await sealedChat.sendSealedMessage({
            channelId,
            clientKey: crypto.randomUUID(),
            body: text
        });
    } catch (caught) {
        console.warn("polaris: a sealed answer from a notice was not sent:", caught);
        return t("messageToasts.notSent");
    }
    if (messageId)
        void fetch(`/api/chat/channels/${encodeURIComponent(channelId)}/read`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId })
        }).catch(() => undefined);
    return null;
}

/** Send an answer to a conversation from its notice. Answers why it did not go,
 *  or null when it did. Exported for its test (test/chat/e2ee/sealed-notice-answer.test.ts). */
export async function answerNotice(
    t: Translate,
    channelId: string,
    messageId: string | undefined,
    text: string
): Promise<string | null> {
    // Sealed by what this page was told (a sealed notice), or by asking: a
    // notice answered after a reload, or in a conversation sealed since, is
    // still sealed - never sent in the clear and refused.
    if (sealedChat.sealedChatActive()) {
        let seals = sealedChannels.has(channelId);
        if (!seals) {
            try {
                seals = await sealedChat.sealsSendsIn(channelId);
            } catch {
                return t("messageToasts.notSent");
            }
        }
        if (seals) return answerSealed(t, channelId, messageId, text);
    }
    const result = await replyFromNoticeAction({ channelId, messageId, body: text }).catch(() => ({
        error: t("messageToasts.notSent")
    }));
    return result.error ?? null;
}

/** Answer from the desktop app's notice, where a refusal is said with another
 *  notice, since that is where somebody is looking: an answer that silently did
 *  not go is the worst way for this to fail. */
async function answerFromDesktop(
    t: Translate,
    channelId: string,
    messageId: string | undefined,
    text: string
): Promise<void> {
    const refused = await answerNotice(t, channelId, messageId, text);
    if (refused) replyNotSent(t, channelId, refused);
}

/**
 * The newest message in a conversation, which is what its notice announced.
 * A sealed one says the conversation seals, as a notice drawn on this page
 * would have: the answer to it goes sealed (sealed chat turned on for the
 * account here, since a page loaded behind the notice has not done it yet).
 */
async function newestAnnounced(viewerId: string, channelId: string): Promise<string | undefined> {
    const { toasts } = await messageToastsAction([channelId], true).catch(() => ({
        toasts: [] as MessageToast[]
    }));
    const newest = toasts.find((one) => one.channelId === channelId);
    if (newest?.sealed && viewerId) {
        sealedChat.configureSealedChat(viewerId);
        sealedChannels.add(channelId);
    }
    return newest?.messageId;
}

function replyNotSent(t: Translate, channelId: string | null, why: string): void {
    void notifyDesktop({
        title: t("messageToasts.replyNotSent"),
        body: why,
        tag: `reply-failed:${channelId ?? "notice"}`,
        href: channelId ? `/chat/c/${channelId}` : "/chat"
    });
}

/**
 * The lengths a conversation can be muted for from its note: the ones somebody
 * reaches for when a room will not stop, and no end. The full set is in the
 * conversation's own menu.
 */
const NOTE_MUTES = [
    { minutes: 60, key: "messageToasts.muteFor.hour" },
    { minutes: 480, key: "messageToasts.muteFor.eightHours" },
    { minutes: 1440, key: "messageToasts.muteFor.day" },
    { minutes: core.MUTE_FOREVER, key: "messageToasts.muteFor.forever" }
] as const;

/** Mute one conversation from its note, the way a phone's notification does.
 *  Answers why it could not, or null. */
async function muteFromNotice(
    t: Translate,
    channelId: string,
    minutes: number
): Promise<string | null> {
    const result = await setMutedAction(channelId, minutes).catch(() => ({
        error: t("messageToasts.muteFailed")
    }));
    return result.error ?? null;
}

export function MessageToasts() {
    const router = useRouter();
    const pathname = usePathname();
    const toast = useToast();
    const scope = useSessionScope();

    // Held in refs because the stream subscription is set up once: a callback
    // rebuilt on every navigation would tear the subscription down with it.
    const here = useRef(pathname);
    here.current = pathname;
    const t = useTranslations("components");
    // Read through a ref, like the toast's own calls below: the effects that
    // answer notices are set up once, and must speak the language of now.
    const words = useRef(t);
    words.current = t;
    const raise = useRef(toast.show);
    raise.current = toast.show;
    const drop = useRef(toast.dismiss);
    drop.current = toast.dismiss;
    const go = useRef(router.push);
    go.current = router.push;

    /** Conversations waiting to be announced, and when this tab heard of each. */
    const pending = useRef(new Map<string, number>());
    /**
     * Conversations caught up while this tab was asking for the words.
     *
     * The queue is copied and cleared before that round trip, so a read landing
     * during it has nothing left to take out - and the announcement would arrive
     * for a conversation the reader is looking straight at. An entry is dropped
     * again when the next message lands in that conversation.
     */
    const caughtUp = useRef(new Set<string>());
    /**
     * The last message announced in each conversation.
     *
     * A conversation followed for mentions answers with the newest message that
     * names this reader, which is usually not the newest message in it - so
     * every ordinary message that lands in the minute after one fetches the same
     * mention back. Without this, that channel raises the note and plays the
     * chime again for each of them, which is the interruption the level exists
     * to prevent. One entry per conversation, so it is bounded by the rail.
     */
    const announced = useRef(new Map<string, string>());
    /** Conversations whose card is sending an answer, kept through the read
     *  that answer causes so the card can say whether it went. */
    const replying = useRef(new Set<string>());
    /**
     * What each conversation's note has said since it was raised: its latest
     * lines and how many messages it stands for. Cleared when the note goes or
     * the conversation is read, so the next one starts again from one. One
     * entry per note on screen, so it is bounded by the stack.
     */
    const groups = useRef(
        new Map<string, { lines: Array<ToastLine & { author: string }>; count: number }>()
    );
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    // The session scope, which is this account's id: it keys the claims that
    // settle which tab of a device acts, and tells this reader's read frame
    // apart from the other side of a conversation catching up.
    const device = useRef(scope);
    device.current = scope;
    /** Do not disturb as it is now, for the batch handler built once below. */
    const quiet = useRef(false);
    quiet.current = useDoNotDisturb();

    const flush = useCallback(async () => {
        const heard = new Map(pending.current);
        const asked = [...heard.keys()];
        pending.current.clear();
        if (asked.length === 0) return;

        const { toasts: arrived, sounder } = await messageToastsAction(asked).catch(() => ({
            toasts: [],
            sounder: null
        }));
        // Which client chimes, as the server sees it now: the window in front of
        // the person may have changed since the stream last said.
        noteSounderKind(sounder);
        const toasts = await withOpenedWords(
            device.current,
            arrived,
            words.current("messageToasts.sealedBody")
        );
        let sounded = false;
        for (const message of toasts) {
            const inThatChat = showsConversation(here.current, message.channelId);
            const alert = arrivalAlert({
                inThatChat,
                attended: tabIsWatched(),
                soundOn: notificationSoundEnabled(),
                doNotDisturb: quiet.current
            });
            // Somebody is reading it, here or in another tab of this browser.
            if (!alert.toast && !alert.sound && !alert.desktop) continue;
            // Read while this was being asked for, here or in another tab.
            if (caughtUp.current.has(message.channelId)) continue;
            const arrivedAt = heard.get(message.channelId) ?? Date.now();
            if (seenOnDevice(message.channelId, arrivedAt)) continue;
            // Already said, and saying it twice is not a second message.
            if (announced.current.get(message.channelId) === message.messageId) continue;
            announced.current.set(message.channelId, message.messageId);

            const t = words.current;
            // Behind the reader's chat lock: the server sent nothing to show,
            // so the note says only that something arrived.
            const who = message.locked
                ? t("messageToasts.locked")
                : message.inChannel
                  ? t("messageToasts.inChannel", {
                        author: message.authorName,
                        channel: message.conversation
                    })
                  : message.authorName;
            const replyTo = message.locked
                ? who
                : message.inChannel
                  ? t("messageToasts.messageChannel", { channel: message.conversation })
                  : t("messageToasts.replyTo", { author: message.authorName });
            if (alert.toast && message.locked) {
                raise.current({
                    key: `${TAG}${message.channelId}`,
                    title: who,
                    onPress: () => go.current(`/chat/c/${message.channelId}`)
                });
            } else if (alert.toast) {
                const group = groups.current.get(message.channelId) ?? { lines: [], count: 0 };
                if (!group.lines.some((line) => line.id === message.messageId)) {
                    group.lines = [
                        ...group.lines,
                        { id: message.messageId, author: message.authorName, text: message.excerpt }
                    ].slice(-KEPT_LINES);
                    group.count += 1;
                }
                groups.current.set(message.channelId, group);
                // Who said each line is only worth a word where more than one
                // person is talking; otherwise the sender above says it.
                const named =
                    !message.direct && new Set(group.lines.map((line) => line.author)).size > 1;
                const note: Toast = {
                    key: `${TAG}${message.channelId}`,
                    title: who,
                    body: message.excerpt,
                    conversation: {
                        sender: message.authorName,
                        where: message.inChannel
                            ? `#${message.conversation}`
                            : message.direct
                              ? t("messageToasts.direct")
                              : message.conversation,
                        lines: group.lines.map((line) => ({
                            id: line.id,
                            text: line.text,
                            author: named ? line.author : undefined
                        })),
                        count: group.count,
                        countLabel: t("messageToasts.count", { count: group.count })
                    },
                    onGone: () => groups.current.delete(message.channelId),
                    // Bounded both ways and never stretched: a tall photo is shown
                    // whole at a smaller size rather than cropped or squashed.
                    media: message.media ? (
                        <ToastPicture src={message.media.src} alt={message.excerpt} />
                    ) : undefined,
                    icon: (
                        <Avatar
                            size={36}
                            person={{
                                id: message.authorId ?? message.channelId,
                                name: message.authorName
                            }}
                        />
                    ),
                    onPress: () => go.current(`/chat/c/${message.channelId}/${message.messageId}`),
                    reply: {
                        placeholder: replyTo,
                        send: async (text) => {
                            replying.current.add(message.channelId);
                            try {
                                return await answerNotice(
                                    t,
                                    message.channelId,
                                    message.messageId,
                                    text
                                );
                            } finally {
                                replying.current.delete(message.channelId);
                            }
                        }
                    },
                    actions: [
                        {
                            // A direct message is the person, so muting it is
                            // muting them; a channel or a group is the room.
                            label: message.direct
                                ? t("messageToasts.mutePerson", { author: message.authorName })
                                : t("messageToasts.muteChannel"),
                            icon: <BellOff className="size-4" />,
                            choices: NOTE_MUTES.map((mute) => ({
                                label: t(mute.key),
                                run: () => muteFromNotice(t, message.channelId, mute.minutes)
                            }))
                        },
                        {
                            label: t("messageToasts.markRead"),
                            icon: <CheckCheck className="size-4" />,
                            run: async () =>
                                (await runNoticeAction(
                                    markReadAction(t, message.channelId, message.messageId)
                                ))
                                    ? null
                                    : t("messageToasts.markReadFailed")
                        }
                    ]
                };
                raise.current(note);
            }

            // Heard, not only seen. A silent card in the corner of a screen
            // somebody is typing on is a message they find later; every
            // messenger makes a noise for the same reason. Once for the batch,
            // and once for the device rather than once per open tab - the tabs
            // settle between themselves which of them makes it, because on an
            // install served over plain http they all believe they hold the
            // connection; see `device-once`.
            if (alert.sound && !sounded) {
                sounded = true;
                void claimForDevice(`${device.current}:message-chime`).then((mine) => {
                    if (mine) playCallSound("message");
                });
            }

            // Past the window as well, when nobody is looking at it, and drawn
            // once however many tabs this browser has open on it.
            if (alert.desktop && noticeAllowed("messages")) {
                void claimForDevice(`${device.current}:message-notice:${message.channelId}`).then(
                    (mine) => {
                        if (!mine) return;
                        void notifyDesktop({
                            // The sender as the title and the conversation under
                            // it where the notice draws a second line; "Ana in
                            // #general" where it does not.
                            title: message.locked ? who : message.authorName,
                            ...(message.inChannel && !message.locked
                                ? { subtitle: message.conversation, combined: who }
                                : {}),
                            ...(message.authorId && !message.locked
                                ? { icon: avatarUrl(message.authorId) }
                                : {}),
                            body: message.excerpt,
                            tag: `${TAG}${message.channelId}`,
                            href: `/chat/c/${message.channelId}/${message.messageId}`,
                            reply: {
                                placeholder: replyTo,
                                send: (text) =>
                                    answerFromDesktop(t, message.channelId, message.messageId, text)
                            },
                            actions: [markReadAction(t, message.channelId, message.messageId)]
                        });
                    }
                );
            }
        }
    }, []);

    useChatStream(
        useCallback(
            (frame, context) => {
                // One of this account's devices is gone (removed, signed out, session ended): a tab with
                // sealed chat on takes its leaves out of the groups now instead of at somebody's send.
                // Not only the tab holding the connection, which may be a page with no sealed chat.
                if (frame.kind === "devices") {
                    if (sealedChat.sealedChatActive())
                        void sealedChat.sweepAnnouncedRemoval().catch(() => undefined);
                    return;
                }
                // Read, somewhere. The notice and the card belong to the tab
                // that raised them, which is usually not the tab the reader
                // caught up in - and a notice offering a message they have just
                // read sends them back to it. The frame reaches every tab of
                // this account, which is what makes this work across windows.
                if (frame.kind === "read") {
                    if (frame.userId !== device.current) return;
                    // Put back to unread on purpose. Withdrawing the notice for
                    // it would undo exactly what they asked for.
                    if (frame.unread) return;
                    pending.current.delete(frame.channelId);
                    announced.current.delete(frame.channelId);
                    groups.current.delete(frame.channelId);
                    caughtUp.current.add(frame.channelId);
                    closeDesktopNotice(`${TAG}${frame.channelId}`);
                    if (!replying.current.has(frame.channelId))
                        drop.current(`${TAG}${frame.channelId}`);
                    return;
                }
                if (frame.kind !== "posted") return;
                // A tab that is neither being looked at nor holding the
                // connection has nobody to tell and nothing to draw.
                if (!context.owner && !tabIsWatched()) return;

                const attended = tabIsWatched();
                // Only what is new is announced. An edit, a reaction or a
                // deletion wakes the conversation too, and notifying for it
                // pinged everybody again on every edit of a message they had
                // already been told about.
                for (const channelId of frame.arrived ?? frame.channels) {
                    // Being read right here: the line is on screen, and the
                    // other tabs are told so they stay quiet about it too.
                    if (attended && showsConversation(here.current, channelId)) {
                        markSeenOnDevice(channelId);
                        continue;
                    }
                    caughtUp.current.delete(channelId);
                    pending.current.set(channelId, Date.now());
                }
                if (pending.current.size === 0) return;

                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => void flush(), SETTLE_MS);
            },
            [flush]
        )
    );

    // An answer to a notice drawn before this page was loaded - the desktop app
    // reloads it when another notice is pressed - still goes where the notice's
    // tag says; any other is said not to have gone rather than dropped.
    useEffect(
        () =>
            answerUnclaimedReplies(async (tag, text) => {
                if (!tag.startsWith(TAG)) {
                    replyNotSent(words.current, null, words.current("messageToasts.noticeGone"));
                    return;
                }
                const channelId = tag.slice(TAG.length);
                const newest = await newestAnnounced(device.current, channelId);
                await answerFromDesktop(words.current, channelId, newest, text);
            }),
        []
    );

    // A "Mark as read" pressed on a notice drawn before this page was loaded.
    useEffect(
        () =>
            actOnUnclaimedNotices(async (tag, action) => {
                if (!tag.startsWith(TAG) || action !== "read") return;
                const channelId = tag.slice(TAG.length);
                const newest = await newestAnnounced(device.current, channelId);
                if (newest) await runNoticeAction(markReadAction(words.current, channelId, newest));
            }),
        []
    );

    useEffect(() => {
        return () => {
            if (timer.current) clearTimeout(timer.current);
        };
    }, []);

    return null;
}
