"use client";

/**
 * Sealed rows shown with their content: each message the server marks
 * `sealed` (its body empty) is opened on this device and drawn with the body
 * it opened to, in place - the same row, the same list. With sealed chat off
 * no row is sealed and the list is returned as it came. A row is opened per
 * version (`sealedEditedAt`), so one edited since it was opened is opened again.
 */

import * as core from "@polaris/core";
import { embedFor } from "@/lib/chat/embeds";
import type { LinkPreviewView } from "@/lib/chat/link-preview";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { currentNetwork, mediaPrefs } from "./media-download";
import { openLast } from "./sealed-lasts";
import { namesViewer } from "@/lib/chat/e2ee/sealed-mentions-client";
import { mediaKindOf, shouldDownload, type MediaDownloadPrefs, type NetworkKind } from "@/lib/chat/offline/media-download";

/** How long a conversation's last line waits before trying a failed opening again, doubled each time. */
export const LAST_RETRY_MS = 5_000;
/** How many times it tries again by itself; keys arriving always try again. */
export const LAST_RETRIES = 5;

/** How many sealed rows are asked to open together. */
const OPEN_BATCH = 50;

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
    stillUrl: (id: string) => string | undefined = sealedStill,
    viewerId: string | null = sealedChat.sealedViewerId()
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
        const card = content.link
            ? { link: content.link.url, preview: openedCard(content.link, content.linkImage), previewPending: false }
            : message.sealedPreviews
              ? playerOnly(content.body)
              : {};
        const forwarded = content.forwarded ? { sealedForwarded: true } : {};
        // The Wi-Fi card the sender sealed: drawn like the plain one, from what the seal holds.
        const wifi = content.wifi ? { components: [{ type: "wifi" as const, ...content.wifi }] } : {};
        // The reader's mark, read here from the opened words as the server reads a plain body (`sealed-mentions-client.ts`).
        const named = !message.mentionsYou && viewerId !== null && namesViewer(content.body, viewerId, message.authorId === viewerId) ? { mentionsYou: true } : {};
        if (!content.files || !message.attachments) return { ...message, body: content.body, poll, ...card, ...forwarded, ...wifi, ...named };
        const refs = new Map(content.files.map((ref) => [ref.id, ref]));
        return {
            ...message,
            body: content.body,
            poll,
            ...card,
            ...forwarded,
            ...wifi,
            ...named,
            attachments: message.attachments.map((file) => {
                const ref = file.sealed ? refs.get(file.id) : undefined;
                if (ref && file.viewOnce) {
                    // Kept for the phone app's screen to be handed, never fetched or drawn here.
                    sealedFiles.noteViewOnceRef(ref);
                    return openedOnce(file, ref);
                }
                if (!ref) return file;
                // Known by its id, so a tap on a chip that did not open by itself opens it (`openNotedFile`).
                sealedFiles.noteFileRef(ref);
                return openedFile(file, ref, fileUrl(ref.id), stillUrl(ref.id));
            })
        };
    });
    return changed ? out : messages;
}

/**
 * A message sealed without a card (it was not ready in time, or predates them)
 * still offers the player its link has, read from the address alone. Nothing is
 * asked of the server, which would learn what the reader is looking at.
 */
function playerOnly(body: string): { link?: string } {
    const link = core.firstLink(body);
    return link && embedFor(link) ? { link } : {};
}

/** A sealed link card as the card draws it: no stored id, and only the picture the seal holds. */
export function openedCard(link: sealedChat.SealedLink, image?: string): LinkPreviewView {
    return { id: "", url: link.url, target: link.target, title: link.title, description: link.description, author: link.author, siteName: link.siteName, accent: link.accent, hasImage: Boolean(image), ...(image ? { image } : {}), steam: null };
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

/** Pictures up to this size open by themselves in a list; anything bigger waits for a tap. */
export const AUTO_OPEN_PICTURE_BYTES = 25 * 1024 * 1024;
/** Any other file (a recording, a document, a video) opens by itself up to this size. */
export const AUTO_OPEN_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Which sealed files a conversation fetches and opens by itself, as the plain
 * list loads them: never for a reader whose media auto-download holds this
 * author's (`autoLoad: false`, `auto-download.ts`), only a kind this device's
 * media download settings take on the network it is on (`media-download.ts`),
 * pictures within `AUTO_OPEN_PICTURE_BYTES`, and anything else only while it
 * is small - each one opened is held whole in memory. The rest is drawn as
 * its chip, and opened when it is tapped.
 */
export function autoOpens(
    ref: sealedChat.SealedFileRef,
    message: Pick<ChatMessageView, "autoLoad">,
    prefs: MediaDownloadPrefs = mediaPrefs(),
    network: NetworkKind = typeof navigator === "undefined" ? "wifi" : currentNetwork()
): boolean {
    if (message.autoLoad === false) return false;
    if (!shouldDownload(mediaKindOf(ref.type), prefs, network)) return false;
    return isInlineImage(ref.type) ? ref.size <= AUTO_OPEN_PICTURE_BYTES : ref.size <= AUTO_OPEN_FILE_BYTES;
}

/**
 * The sealed files of these opened messages that this page has not opened yet
 * (never one sent to be seen once). One that did not open, or that was let go
 * for room (`fileEvicted`), is not asked for again by itself: only a tap does.
 */
export function unopenedFiles(
    messages: readonly ChatMessageView[],
    opened: (id: string, editedAt?: string) => sealedChat.SealedContent | null | undefined = sealedChat.openedContent,
    wanted: (ref: sealedChat.SealedFileRef, message: ChatMessageView) => boolean = () => true
): sealedChat.SealedFileRef[] {
    const out: sealedChat.SealedFileRef[] = [];
    for (const message of messages) {
        // Some surfaces (pins, search hits) carry no attachment list at all.
        if (!message.sealed || !message.attachments?.some((file) => file.sealed)) continue;
        const files = opened(message.id, message.sealedEditedAt)?.files ?? [];
        const stored = new Set(message.attachments.filter((file) => file.sealed && !file.viewOnce).map((file) => file.id));
        for (const ref of files)
            if (stored.has(ref.id) && wanted(ref, message) && !sealedFiles.openedFileUrl(ref.id) && !sealedFiles.fileFailed(ref.id) && !sealedFiles.fileEvicted(ref.id)) out.push(ref);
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
    wanted?: (ref: sealedChat.SealedFileRef, message: ChatMessageView) => boolean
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
    // A file opened elsewhere on the page (a tap on its chip) is drawn here too.
    useEffect(() => sealedFiles.onFileOpened(() => setVersion((current) => current + 1)), []);
    // A row edited or deleted while it waited leaves nothing waiting under its old version (BUG-0314).
    useEffect(() => {
        if (active) sealedChat.settleWaiting(messages);
    }, [active, messages]);
    useEffect(() => {
        if (!active) return;
        const wanted = unopened(messages);
        if (!wanted.size) return;
        let live = true;
        // Newest first, a screenful at a time and all at once: each batch draws as it lands.
        for (const [channelId, ids] of wanted) {
            const newest = [...ids].reverse();
            for (let at = 0; at < newest.length; at += OPEN_BATCH)
                sealedChat
                    .openSealed(channelId, newest.slice(at, at + OPEN_BATCH))
                    .then(() => {
                        if (live) setVersion((current) => current + 1);
                    })
                    .catch((caught: unknown) => console.warn("polaris: sealed messages could not be opened here:", caught));
        }
        return () => {
            live = false;
        };
    }, [active, messages, keyed]);
    // What opened is kept on this device, so it draws at once the next time; a deleted row's copy goes.
    useEffect(() => {
        if (!active) return;
        sealedChat.forgetOpenedRows(messages.filter((message) => message.deleted && message.sealed).map((message) => message.id));
        sealedChat.keepOpenedRows(
            messages
                // A view-once file's key is never written down.
                .filter((message) => message.sealed && !message.deleted && !message.changeWaiting && !message.attachments?.some((file) => file.viewOnce))
                .map((message) => ({ id: message.id, channelId: message.channelId, editedAt: message.sealedEditedAt, expiresAt: message.expiresAt }))
        );
    }, [active, messages, version]);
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
    const askedReactions = useRef<sealedReactions.AskedReactions>(new Map());
    // The sealed reaction sets on these messages, read and opened again whenever the rows change
    // (a reaction anywhere publishes a change that brings new rows), at most a page of messages per read.
    useEffect(() => {
        if (!active) return;
        sealedReactions.noteSealedReactions(messages);
        const wanted = new Map<string, string[]>();
        for (const message of sealedReactions.reactionsDue(askedReactions.current, messages)) wanted.set(message.channelId, [...(wanted.get(message.channelId) ?? []), message.id]);
        if (!wanted.size) return;
        for (const [channelId, ids] of wanted)
            for (let at = 0; at < ids.length; at += 100) {
                const batch = ids.slice(at, at + 100);
                sealedReactions
                    .loadSealedReactions(channelId, batch)
                    // Bumped even when these rows were replaced meanwhile: the sets are kept either way, and the next rows ask for nothing more.
                    .then(() => setVersion((current) => current + 1))
                    .catch((caught: unknown) => {
                        sealedReactions.askFailed(askedReactions.current, batch);
                        console.warn("polaris: sealed reactions could not be opened here:", caught);
                    });
            }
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
    /** Bumped to try again: keys reached this account here, or a failed try's wait ran out. */
    const [attempt, setAttempt] = useState(0);
    const active = useSealedChatActive();
    // Keys arriving for this conversation open what waited on them, and what failed is tried again.
    useEffect(
        () =>
            sealedChat.onKeysArrived((arrived) => {
                if (arrived === channelId) setAttempt((current) => current + 1);
            }),
        [channelId]
    );
    useEffect(() => {
        if (!id || !active || sealedChat.openedContent(id, editedAt) !== undefined) return;
        let live = true;
        let retry: ReturnType<typeof setTimeout> | undefined;
        // Together with the other rows of the list (`sealed-lasts.ts`): one request for all of them, not one each.
        openLast(channelId, { id, ...(editedAt ? { editedAt } : {}) })
            .then(() => {
                if (!live) return;
                setFailed(null);
                setVersion((current) => current + 1);
            })
            .catch((caught: unknown) => {
                console.warn("polaris: a sealed message could not be opened here:", caught);
                if (!live) return;
                setFailed(`${id}@${editedAt ?? ""}`);
                // A failure may pass (a dropped request, a device still opening): tried again a while later,
                // more slowly each time, rather than reading "Couldn't be opened" until the next message.
                if (attempt < LAST_RETRIES) retry = setTimeout(() => setAttempt((current) => current + 1), LAST_RETRY_MS * 2 ** attempt);
            });
        return () => {
            live = false;
            if (retry) clearTimeout(retry);
        };
    }, [active, channelId, id, editedAt, attempt]);
    return useMemo(() => {
        if (!last || !id) return last;
        const content = sealedChat.openedContent(id, editedAt);
        if (content) return { ...last, body: plainExcerpt(content.body, PREVIEW_CHARS), sealedOpen: "opened" as const };
        // Null is tried and did not open; undefined is not tried yet, or waiting for its key.
        if (content === null || failed === `${id}@${editedAt ?? ""}`) return { ...last, sealedOpen: "failed" as const };
        return last;
    }, [last, id, editedAt, version, failed]);
}

/** One sealed message a surface names without holding it as a row (a reminder): where it is and which version. */
export interface SealedMention {
    readonly id: string;
    readonly channelId: string;
    readonly sealed?: boolean;
    readonly sealedEditedAt?: string;
}

/**
 * The one-line excerpt of each sealed message in `entries`, opened on this
 * device (the server holds none): a string once opened, null when it was tried
 * and did not open, undefined while it is still opening. Entries that are not
 * sealed are answered undefined, and keep their own excerpt.
 */
export function useOpenedExcerpts(entries: readonly SealedMention[]): (id: string) => string | null | undefined {
    const [version, setVersion] = useState(0);
    const active = useSealedChatActive();
    useEffect(() => {
        if (!active) return;
        const wanted = new Map<string, sealedChat.SealedRef[]>();
        for (const entry of entries)
            if (entry.sealed && sealedChat.openedContent(entry.id, entry.sealedEditedAt) === undefined)
                wanted.set(entry.channelId, [...(wanted.get(entry.channelId) ?? []), { id: entry.id, ...(entry.sealedEditedAt ? { editedAt: entry.sealedEditedAt } : {}) }]);
        if (!wanted.size) return;
        let live = true;
        for (const [channelId, refs] of wanted)
            sealedChat
                .openSealed(channelId, refs)
                .then(() => {
                    if (live) setVersion((current) => current + 1);
                })
                .catch((caught: unknown) => console.warn("polaris: sealed messages could not be opened here:", caught));
        return () => {
            live = false;
        };
    }, [active, entries]);
    return useMemo(() => {
        void version;
        const versions = new Map(entries.map((entry) => [entry.id, entry]));
        return (id: string) => {
            const entry = versions.get(id);
            if (!entry?.sealed) return undefined;
            const content = sealedChat.openedContent(id, entry.sealedEditedAt);
            if (content === undefined) return undefined;
            return content ? plainExcerpt(content.body, PREVIEW_CHARS) : null;
        };
    }, [entries, version]);
}
