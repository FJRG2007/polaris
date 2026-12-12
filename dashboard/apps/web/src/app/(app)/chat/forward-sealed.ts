"use client";

/**
 * Forwarding into a conversation this page seals (docs/chat-e2ee-mls.md,
 * "Sealed forwards"), the way Signal and WhatsApp do it: the server cannot
 * copy a message into a sealed conversation, since it cannot read either one,
 * so this page takes what it already shows - the words and the files, opened
 * here when they are sealed - and sends them as a new sealed message of its
 * own through the ordinary sealed send. The copy says it was forwarded and
 * names nobody; the forwarder's note follows as a message of its own.
 *
 * Before anything is sealed the server answers whether the original may be
 * passed on at all (`sealedForwardCheckAction`), by the same rules a plain
 * forward is held to.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { sealedForwardCheckAction } from "./actions";
import type { RecordedSound } from "./voice-recorder";
import { sendSealedWithFiles } from "./send-with-files";
import type { ChatSentTranslation } from "@polaris/core";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import type { ChatMessageView } from "@/lib/chat/messages";
import * as sealedFiles from "@/lib/chat/e2ee/sealed-files";
import type { Sent } from "@/components/transfers/move-file";

/**
 * Why this message's content cannot travel as a new sealed message, or null
 * when it can. Only words and files travel: a poll's votes and a place on a
 * map live beside the message on the server, and a sealed copy would carry
 * neither. A sealed original this page has not opened has nothing to copy.
 */
export function sealedCarryBlock(
    message: Pick<ChatMessageView, "id" | "sealed" | "sealedEditedAt" | "poll" | "location">,
    opened: (
        id: string,
        editedAt?: string
    ) => sealedChat.SealedContent | null | undefined = sealedChat.openedContent
): "poll" | "location" | "unopened" | null {
    if (message.poll) return "poll";
    if (message.location) return "location";
    if (message.sealed && !opened(message.id, message.sealedEditedAt)) return "unopened";
    return null;
}

/** One file of the original, as bytes to seal again. */
interface Carried {
    readonly file: File;
    readonly spoiler: boolean;
    readonly sound: RecordedSound | undefined;
}

async function bytesOf(url: string): Promise<Blob> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`the file answered ${response.status}`);
    return response.blob();
}

/** The original's files in the clear, in order: sealed ones opened here, plain ones fetched. */
async function carriedFiles(
    message: ChatMessageView,
    content: sealedChat.SealedContent | null
): Promise<Carried[]> {
    if (content) {
        const out: Carried[] = [];
        for (const ref of content.files ?? []) {
            const url = await sealedFiles.openSealedFile(ref);
            if (!url) throw new Error("a sealed file did not open here");
            out.push({
                file: new File([await bytesOf(url)], ref.name, { type: ref.type }),
                spoiler: ref.spoiler === true,
                sound:
                    ref.durationMs && ref.waveform
                        ? { durationMs: ref.durationMs, waveform: ref.waveform }
                        : undefined
            });
        }
        return out;
    }
    const out: Carried[] = [];
    for (const file of message.attachments) {
        const blob = await bytesOf(`/api/chat/attachments/${encodeURIComponent(file.id)}`);
        out.push({
            file: new File([blob], file.name, { type: file.contentType }),
            spoiler: file.spoiler,
            sound:
                file.durationMs && file.waveform
                    ? { durationMs: file.durationMs, waveform: file.waveform }
                    : undefined
        });
    }
    return out;
}

/**
 * Forward `message` into `channelId` as a new sealed message, then the note.
 * Answers nothing when both went, the sentence to show when the forward did
 * not, and `noteLost` when the forward went and only the note did not - told
 * apart because trying that conversation again would send the copy twice.
 */
export async function forwardSealed(input: {
    readonly message: ChatMessageView;
    readonly channelId: string;
    /** The unlock proof for the conversation the original is in. */
    readonly proof: string | null;
    readonly note: string;
    readonly translation?: ChatSentTranslation;
    readonly notSent: string;
    readonly notUploaded: (sent: Sent, name: string) => string;
}): Promise<{ error?: string; noteLost?: true }> {
    const { message, channelId } = input;
    if (sealedCarryBlock(message)) return { error: input.notSent };
    const allowed = await sealedForwardCheckAction(
        { messageId: message.id, channelId },
        input.proof
    ).catch(() => ({ error: input.notSent }));
    if (allowed.error) return { error: allowed.error };
    const content = message.sealed
        ? (sealedChat.openedContent(message.id, message.sealedEditedAt) ?? null)
        : null;
    let files: Carried[];
    try {
        files = await carriedFiles(message, content);
    } catch (caught) {
        console.warn("polaris: a file to forward could not be read here:", caught);
        return { error: input.notSent };
    }
    const sent = await sendSealedWithFiles({
        channelId,
        body: content ? content.body : message.body,
        files: files.map((one) => one.file),
        spoilers: files.flatMap((one, at) => (one.spoiler ? [at] : [])),
        // By position, as the composer hands them: a file that is not a recording has none.
        sounds: files.map((one) => one.sound) as readonly RecordedSound[],
        forwarded: true,
        notUploaded: input.notUploaded,
        notSent: input.notSent
    });
    if (sent !== "sent") return { error: sent.error ?? input.notSent };
    const note = input.note.trim();
    if (!note) return {};
    try {
        await sealedChat.sendSealedMessage({
            channelId,
            clientKey: randomUuid(),
            body: note,
            ...(input.translation ? { translation: input.translation } : {})
        });
        return {};
    } catch (caught) {
        console.warn("polaris: the note after a sealed forward was not sent:", caught);
        return { noteLost: true };
    }
}
