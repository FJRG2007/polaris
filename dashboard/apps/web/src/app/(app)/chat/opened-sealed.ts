"use client";

/**
 * Sealed rows shown with their content: each message the server marks
 * `sealed` (its body empty) is opened on this device and drawn with the body
 * it opened to, in place - the same row, the same list. With sealed chat off
 * no row is sealed and the list is returned as it came. A row is opened per
 * version (`sealedEditedAt`), so one edited since it was opened is opened again.
 */

import type { LinkPreviewView } from "@/lib/chat/link-preview";
import { useEffect, useMemo, useState } from "react";
import { useSealedChatActive } from "./sealed-active";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import type { ChatAttachmentView, ChatMessageView } from "@/lib/chat/messages";
import type { ChatPollView } from "@/lib/chat/polls";
import * as sealedFiles from "@/lib/chat/e2ee/sealed-files";
import { isInlineImage } from "@/lib/mime";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import { sealedStill, stillTried, takeSealedStill, wantsStill } from "./sealed-stills";
import * as sealedReactions from "./sealed-reactions";
import type { SealedOpening } from "./phone-chat";

/** As much of an opened body as a list row shows (as `last-messages.ts` cuts a plain one). */
const PREVIEW_CHARS = 160;

/** The sealed rows (as versions) this page has not opened yet, per conversation. */
export function unopened(
    messages: readonly ChatMessageView[],
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined = sealedChat.openedContent
): Map<string, sealedChat.SealedRef[]> {
    const out = new Map<string, sealedChat.SealedRef[]>();
    const add = (channelId: string, ref: sealedChat.SealedRef) => {
        const refs = out.get(channelId) ?? [];
        if (!refs.some((one) => (typeof one === "string" ? one : one.id) === (typeof ref === "string" ? ref : ref.id))) refs.push(ref);
        out.set(channelId, refs);
    };
    const listed = new Set(messages.map((message) => message.id));
    for (const message of messages) {
        if (message.sealed && opened(message.id, message.sealedEditedAt) === undefined) add(message.channelId, { id: message.id, editedAt: message.sealedEditedAt });
        // A sealed message answered from further back than the page holds: opened for its quote line.
        const quote = message.quote;
        if (quote?.sealed && quote.channelId && !listed.has(quote.id) && opened(quote.id) === undefined) add(quote.channelId, quote.id);
    }
    return out;
}

/**
 * A reply's quote of a sealed message with its words: the server sends it
 * empty, since it cannot read them. Taken from the quoted message as this page
 * opened it - the version in the list when it is there, else the one opened for
 * the quote alone. Left as it came until that opens.
 */
function openedQuote(
    message: ChatMessageView,
    byId: ReadonlyMap<string, ChatMessageView>,
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined
): ChatMessageView {
    const quote = message.quote;
    if (!quote?.sealed || quote.excerpt) return message;
    const listed = byId.get(quote.id);
    const content = opened(quote.id, listed?.sealedEditedAt);
    if (!content?.body) return message;
    return { ...message, quote: { ...quote, excerpt: plainExcerpt(content.body, PREVIEW_CHARS) } };
}

/** Draw a sealed row with what its version opened to; one that did not open keeps its empty body. */
export function withOpened(
    messages: readonly ChatMessageView[],
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined,
    fileUrl: (id: string) => string | undefined = sealedFiles.openedFileUrl,
    stillUrl: (id: string) => string | undefined = sealedStill
): readonly ChatMessageView[] {
    let changed = false;
    const byId = new Map(messages.map((message) => [message.id, message]));
    const out = messages.map((row) => {
        const message = openedQuote(row, byId, opened);
        if (message !== row) changed = true;
        // A row drawn with an edit still waiting here already carries its words.
        if (!message.sealed || message.changeWaiting) return message;
        const content = opened(message.id, message.sealedEditedAt);
        // Tried and did not open (null; one waiting for its key is undefined here): said so, never an empty bubble.
        if (content === null) {
            if (message.sealedUnopened) return message;
            changed = true;
            return { ...message, sealedUnopened: true };
        }
        if (!content) return message;
        changed = true;
        const poll = message.poll && content.poll ? openedPoll(message.poll, content.poll) : message.poll;
        // The card the sender sealed with it: the server attaches none to a sealed row.
        const card = content.link ? { link: content.link.url, preview: openedCard(content.link), previewPending: false } : {};
        const forwarded = content.forwarded ? { sealedForwarded: true } : {};
        if (!content.files || !message.attachments) return { ...message, body: content.body, poll, ...card, ...forwarded };
        const refs = new Map(content.files.map((ref) => [ref.id, ref]));
        return {
            ...message,
            body: content.body,
            poll,
            ...card,
            ...forwarded,
            attachments: message.attachments.map((file) => {
                const ref = file.sealed ? refs.get(file.id) : undefined;
                if (ref && file.viewOnce) {
                    // Kept for the phone app's screen to be handed, never fetched or drawn here.
                    sealedFiles.noteViewOnceRef(ref);
                    return openedOnce(file, ref);
                }
                return ref ? openedFile(file, ref, fileUrl(ref.id), stillUrl(ref.id)) : file;
            })
        };
    });
    return changed ? out : messages;
}

/** A sealed link card as the card draws it: no stored id and no picture to ask for. */
export function openedCard(link: sealedChat.SealedLink): LinkPreviewView {
    return { id: "", url: link.url, target: link.target, title: link.title, description: link.description, author: link.author, siteName: link.siteName, accent: link.accent, hasImage: false, steam: null };
}

/** A sealed poll's answers named from its seal, by position (the server's answer rows hold no words). */
export function openedPoll(poll: ChatPollView, sealed: sealedChat.SealedPoll): ChatPollView {
    return { ...poll, options: poll.options.map((option, at) => (option.text ? option : { ...option, text: sealed.options[at] ?? "" })) };
}

/** `fresh` with each answer's words taken from `drawn` where the server sent none (a sealed poll). */
export function keepTexts(fresh: ChatPollView, drawn: ChatPollView): ChatPollView {
    const words = new Map(drawn.options.map((option) => [option.id, option.text]));
    return { ...fresh, options: fresh.options.map((option) => (option.text ? option : { ...option, text: words.get(option.id) ?? "" })) };
}

/** A sealed attachment drawn as what its seal says it is; `url` once its bytes opened on this page. */
export function openedFile(
    file: ChatAttachmentView,
    ref: sealedChat.SealedFileRef,
    url: string | undefined,
    still?: string
): ChatAttachmentView {
    return {
        ...file,
        name: ref.name,
        contentType: ref.type,
        size: ref.size,
        width: ref.shape?.w ?? null,
        height: ref.shape?.h ?? null,
        thumbhash: ref.shape?.th ?? null,
        durationMs: ref.durationMs ?? null,
        waveform: ref.waveform ?? null,
        spoiler: ref.spoiler === true,
        inline: isInlineImage(ref.type),
        hasPoster: false,
        ...(url ? { openedUrl: url } : {}),
        ...(still ? { openedPosterUrl: still } : {})
    };
}

/**
 * A sealed view-once file as its closed card draws it: what it is (a photo, a
 * video, a recording, a text) from its seal, and nothing about how it looks.
 */
export function openedOnce(file: ChatAttachmentView, ref: sealedChat.SealedFileRef): ChatAttachmentView {
    return { ...file, name: ref.name, contentType: ref.type, size: ref.size, width: null, height: null, thumbhash: null, spoiler: false, inline: false, hasPoster: false };
}

/** The sealed files of these opened messages that this page has not opened yet (never one sent to be seen once). */
export function unopenedFiles(
    messages: readonly ChatMessageView[],
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined = sealedChat.openedContent,
    wanted: (ref: sealedChat.SealedFileRef) => boolean = () => true
): sealedChat.SealedFileRef[] {
    const out: sealedChat.SealedFileRef[] = [];
    for (const message of messages) {
        // Some surfaces (pins, search hits) carry no attachment list at all.
        if (!message.sealed || !message.attachments?.some((file) => file.sealed)) continue;
        const files = opened(message.id, message.sealedEditedAt)?.files ?? [];
        const stored = new Set(message.attachments.filter((file) => file.sealed && !file.viewOnce).map((file) => file.id));
        for (const ref of files) if (stored.has(ref.id) && wanted(ref) && !sealedFiles.openedFileUrl(ref.id)) out.push(ref);
    }
    return out;
}

/** `messages` drawn opened; `wanted` picks which of their sealed files are fetched and opened (all by default). */
/** The opened sealed videos of these messages with no still tried on this page yet. */
export function stillsToTake(
    messages: readonly ChatMessageView[],
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined = sealedChat.openedContent
): { ref: sealedChat.SealedFileRef; url: string }[] {
    const out: { ref: sealedChat.SealedFileRef; url: string }[] = [];
    for (const message of messages) {
        if (!message.sealed || !message.attachments?.some((file) => file.sealed)) continue;
        for (const ref of opened(message.id, message.sealedEditedAt)?.files ?? []) {
            const url = sealedFiles.openedFileUrl(ref.id);
            if (url && wantsStill(ref) && !stillTried(ref.id)) out.push({ ref, url });
        }
    }
    return out;
}

export function useOpenedSealed(
    messages: readonly ChatMessageView[],
    wanted?: (ref: sealedChat.SealedFileRef) => boolean
): readonly ChatMessageView[] {
    // Bumped when an open lands, so the rows are drawn again from the page's cache.
    const [version, setVersion] = useState(0);
    // Bumped when keys reach this account in one of these conversations: what waited on them is opened again.
    const [keyed, setKeyed] = useState(0);
    // Read as a store: rows mounted before sealed chat turned on are opened once it does (BUG-0232).
    const active = useSealedChatActive();
    useEffect(() => {
        const here = new Set(messages.map((message) => message.channelId));
        return sealedChat.onKeysArrived((channelId) => {
            if (here.has(channelId)) setKeyed((current) => current + 1);
        });
    }, [messages]);
    // A row edited or deleted while it waited leaves nothing waiting under its old version (BUG-0314).
    useEffect(() => {
        if (active) sealedChat.settleWaiting(messages);
    }, [active, messages]);
    useEffect(() => {
        if (!active) return;
        const wanted = unopened(messages);
        if (!wanted.size) return;
        let live = true;
        for (const [channelId, ids] of wanted)
            sealedChat
                .openSealed(channelId, ids)
                .then(() => {
                    if (live) setVersion((current) => current + 1);
                })
                .catch((caught: unknown) => console.warn("polaris: sealed messages could not be opened here:", caught));
        return () => {
            live = false;
        };
    }, [active, messages, keyed]);
    // The files of opened messages, fetched and opened once each; a row draws one when it lands.
    useEffect(() => {
        if (!active) return;
        let live = true;
        for (const ref of unopenedFiles(messages, sealedChat.openedContent, wanted))
            void sealedFiles.openSealedFile(ref).then((url) => {
                if (url && live) setVersion((current) => current + 1);
            });
        return () => {
            live = false;
        };
    }, [active, messages, version, wanted]);
    // A still for each opened sealed video (opened here, prefetched, or the sender's own), taken once.
    useEffect(() => {
        if (!active) return;
        let live = true;
        for (const { ref, url } of stillsToTake(messages))
            void takeSealedStill(ref, url).then((still) => {
                if (still && live) setVersion((current) => current + 1);
            });
        return () => {
            live = false;
        };
    }, [active, messages, version]);
    // The sealed reaction sets on these messages, read and opened again whenever the rows change
    // (a reaction anywhere publishes a change that brings new rows), at most a page of messages per read.
    useEffect(() => {
        if (!active) return;
        sealedReactions.noteSealedReactions(messages);
        const wanted = new Map<string, string[]>();
        for (const message of messages)
            if (message.sealedReactions) wanted.set(message.channelId, [...(wanted.get(message.channelId) ?? []), message.id]);
        if (!wanted.size) return;
        let live = true;
        for (const [channelId, ids] of wanted)
            for (let at = 0; at < ids.length; at += 100)
                sealedReactions
                    .loadSealedReactions(channelId, ids.slice(at, at + 100))
                    .then(() => {
                        if (live) setVersion((current) => current + 1);
                    })
                    .catch((caught: unknown) => console.warn("polaris: sealed reactions could not be opened here:", caught));
        return () => {
            live = false;
        };
    }, [active, messages]);
    // `version` is what says the cache moved.
    return useMemo(() => {
        const shown = withOpened(messages, sealedChat.openedContent);
        const counted = shown.map(sealedReactions.withOpenedReactions);
        // The same list back when no row took sealed reactions, as `withOpened` does.
        return counted.every((message, at) => message === shown[at]) ? shown : counted;
    }, [messages, version]);
}

/** The same for a list whose entries each hold one message (pins, search hits). */
export function useOpenedWithin<T extends { readonly message: ChatMessageView }>(entries: readonly T[] | null): readonly T[] | null {
    const inner = useMemo(() => (entries ?? []).map((entry) => entry.message), [entries]);
    const opened = useOpenedSealed(inner);
    return useMemo(() => {
        if (!entries || opened === inner) return entries;
        return entries.map((entry, index) => (opened[index] === entry.message ? entry : { ...entry, message: opened[index]! }));
    }, [entries, inner, opened]);
}

/**
 * A conversation's last line with a sealed message opened on this device and
 * cut to one row; empty until it opens. `sealedOpen` says what became of it
 * here - opened (a line of only files then reads as an attachment), or tried
 * and not opened - so the row never sits blank once it is known.
 */
export function useOpenedLast<T extends { readonly body: string; readonly sealedId?: string; readonly sealedEditedAt?: string }>(
    channelId: string,
    last: T | null
): (T & { readonly sealedOpen?: SealedOpening }) | null {
    const id = last?.sealedId;
    const editedAt = last?.sealedEditedAt;
    const [version, setVersion] = useState(0);
    /** The version whose opening threw here (the device would not start, a read refused). */
    const [failed, setFailed] = useState<string | null>(null);
    const active = useSealedChatActive();
    useEffect(() => {
        if (!id || !active || sealedChat.openedContent(id, editedAt) !== undefined) return;
        let live = true;
        sealedChat
            .openSealed(channelId, [{ id, editedAt }])
            .then(() => {
                if (live) setVersion((current) => current + 1);
            })
            .catch((caught: unknown) => {
                console.warn("polaris: a sealed message could not be opened here:", caught);
                if (live) setFailed(`${id}@${editedAt ?? ""}`);
            });
        return () => {
            live = false;
        };
    }, [active, channelId, id, editedAt]);
    return useMemo(() => {
        if (!last || !id) return last;
        const content = sealedChat.openedContent(id, editedAt);
        if (content) return { ...last, body: plainExcerpt(content.body, PREVIEW_CHARS), sealedOpen: "opened" as const };
        // Null is tried and did not open; undefined is not tried yet, or waiting for its key.
        if (content === null || failed === `${id}@${editedAt ?? ""}`) return { ...last, sealedOpen: "failed" as const };
        return last;
    }, [last, id, editedAt, version, failed]);
}
