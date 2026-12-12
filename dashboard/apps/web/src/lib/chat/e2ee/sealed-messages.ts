/**
 * Sealed chat messages on the server (docs/chat-e2ee-mls.md): it stores what a
 * device sealed and hands it back, and never sees the content.
 *
 * Taking one: the device is the session's own, the conversation's group
 * exists and is at least at the message's epoch (a key from an epoch that has
 * not happened yet is a forgery or a fork), and the device's signature
 * verifies under the signature key the server holds for it - so the row
 * cannot claim another device, account or message. That key is copied onto
 * the row, which is what a reader checks the signature against later, after
 * the device may have registered a new one. The message itself goes through
 * the ordinary `send`, with an empty body: every rule about who may post
 * where still applies, and nothing that reads a body (previews, mentions,
 * link cards, commands, search) has anything to read.
 *
 * A member the server runs (Polar, a webhook; `service-members.ts`) has no
 * account, so its message cannot go through `send`: it is written the way
 * Polar's and a webhook's plain messages are - no author, Polar's name or the
 * webhook's - with the same sealed columns and the same checks.
 *
 * Editing one: every check a plain edit makes (`messages.requireRewritable`:
 * the author's own, not deleted, not a poll, inside the edit window), then the
 * same device, epoch and signature checks as taking one, over the same message
 * id - plus an epoch no older than the one it replaces, and the next revision
 * of the stored one (the revision is in what the device signed, so a reader
 * that has seen a version refuses any older one handed back as the latest).
 * The row only moves from the revision it was read at, so two edits racing
 * cannot both land on it. Polar's device writes over its own sealed answer
 * the same way (its "Try again"), with no edit window, as its plain ones. The version replaced is kept, sealed as it was,
 * where the scope keeps history.
 *
 * Reading: only messages the account may see - in a conversation it reaches,
 * not deleted, not past their expiry, not another reader's ephemeral answer.
 */

import * as core from "@polaris/core";
import { prisma, Prisma } from "@polaris/db";
import { can } from "@polaris/auth";
import { claimUploads, UploadRefused } from "@/lib/chat/uploads";
import { removeStoredFiles, type StoredAttachment } from "@/lib/chat/attachments";
import { senderWatermark } from "@/lib/chat/view-once";
import type { ViewOnceChoice } from "@/lib/chat/view-once-choice";
import { publishChatChange } from "@/lib/chat/live";
import { expiryForChannel } from "@/lib/chat/vanish";
import { unhideOnMessage } from "@/lib/chat/chat-lock";
import * as messages from "@/lib/chat/messages";
import { rulesForChannel } from "@/lib/chat/rules";
import * as content from "@polaris/chat-crypto/message-content";
import { POLAR_SERVICE, POLAR_SERVICE_ID, WEBHOOK_SERVICE_ID, serviceDevice, serviceKind, type ServiceKind } from "@/lib/chat/service-members";

export const MAX_SEALED_READ = 100;

/** What a device sends for one sealed message (validated by `mlsBody`). */
export interface SealedSend {
    channelId: string;
    device: string;
    /** The message id the content is bound to, and the send's idempotency key. */
    clientKey: string;
    parentId?: string | null;
    /** The message this one answers, quoted above it (metadata, as a thread is). */
    replyToId?: string | null;
    /** Sealed files staged for this message (`claimUploads(..., sealed)`); their keys are inside the seal. */
    uploads?: readonly string[];
    /**
     * Which of `uploads` are to be seen once, by position (`view-once-choice.ts`).
     * The server keeps only that, the timer and where the sender's phone said it
     * came from: the file's key and type stay in the seal, so what is refused
     * after one opening and purged is a blob nobody here can read.
     */
    viewOnce?: readonly ViewOnceChoice[];
    /** Whether the send came from the phone app, the only picker believed about a camera. */
    fromPhone?: boolean;
    /** A poll: its question and answers are inside the seal; the server keeps one empty answer row per answer, the rules and the votes. */
    poll?: { options: number; multiple: boolean; hideResults: boolean; anonymous: boolean; hours: number };
    /** A new forum post: its title is inside the seal; the server keeps the post row with no title, and its tags. */
    forum?: { tagIds: readonly string[] };
    epoch: bigint;
    senderLeaf: number;
    ciphertext: Uint8Array;
    signature: Uint8Array;
}

/** Why a sealed message was not taken; the route answers it as a refusal. */
export class SealedRefusal extends Error {
    constructor(readonly reason: "unknownDevice" | "unknownGroup" | "futureEpoch" | "olderEpoch" | "staleRevision" | "notSealed" | "badSignature" | "filesRefused" | "pollRefused" | "forumRefused") {
        super(`the sealed message was refused (${reason})`);
        this.name = "SealedRefusal";
    }
}

const owned = (value: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(value);

/** What a device sealed and signed for one message, checked the same way wherever it is taken. */
export type SealedSeal = Pick<SealedSend, "channelId" | "device" | "clientKey" | "epoch" | "senderLeaf" | "ciphertext" | "signature">;

/**
 * The device is `userId`'s own, the conversation's group exists and is at
 * exactly the seal's epoch, and the signature verifies under the key the
 * server holds for the device. Answers that key and the group's epoch.
 */
export async function verifySeal(userId: string, input: SealedSeal): Promise<{ signatureKey: Uint8Array; groupEpoch: bigint }> {
    const [device, group] = await Promise.all([
        prisma.mlsDevice.findUnique({ where: { userId_device: { userId, device: input.device } }, select: { signatureKey: true } }),
        prisma.mlsGroup.findUnique({ where: { channelId: input.channelId }, select: { epoch: true } })
    ]);
    if (!device) throw new SealedRefusal("unknownDevice");
    if (!group) throw new SealedRefusal("unknownGroup");
    if (input.epoch > group.epoch) throw new SealedRefusal("futureEpoch");
    // Only under the group's current epoch: a key the group has left may be held by somebody removed since.
    // The sending device seals again over the newer group when told so.
    if (input.epoch < group.epoch) throw new SealedRefusal("olderEpoch");
    const binding = { conversationId: input.channelId, epoch: input.epoch, messageId: input.clientKey, senderLeaf: input.senderLeaf };
    const signatureKey = new Uint8Array(device.signatureKey);
    if (!(await content.verifyMessageSignature(signatureKey, binding, input.ciphertext, input.signature))) throw new SealedRefusal("badSignature");
    return { signatureKey, groupEpoch: group.epoch };
}

/**
 * Store one sealed message for `userId`; answers the message id (the stored one on a repeat).
 *
 * `preclaimed` is a scheduled message's sealed files, claimed when it was
 * scheduled (`scheduled.ts`): they are not claimed again, and a send that
 * fails leaves their bytes, since the waiting row still names them.
 */
export async function sendSealed(userId: string, input: SealedSend, preclaimed?: readonly StoredAttachment[]): Promise<string> {
    const { signatureKey } = await verifySeal(userId, input);
    const service = serviceKind(userId);
    // A poll carries no files, and is asked by a person.
    if (input.poll && (service || input.uploads?.length)) throw new SealedRefusal("pollRefused");
    // A forum post is opened by a person, and is not a poll.
    if (input.forum && (service || input.poll)) throw new SealedRefusal("forumRefused");
    if (service) {
        if (input.uploads?.length) throw new SealedRefusal("filesRefused");
        return postAsService(service, input, signatureKey);
    }
    if (input.uploads?.length || preclaimed?.length) {
        // A retry of a send that landed answers the stored message: its uploads were claimed by it.
        const already = await prisma.chatMessage.findFirst({ where: { authorId: userId, clientKey: input.clientKey }, select: { id: true } });
        if (already) return already.id;
    }
    // To be seen once: never scheduled (the plain scheduler refuses it too), never on a poll, and only over files it names.
    if (input.viewOnce?.length && (preclaimed || !viewOnceFits(input.viewOnce, input.uploads?.length ?? 0))) throw new SealedRefusal("filesRefused");
    const claimed = preclaimed ?? (input.uploads?.length ? await sealedFiles(userId, input.channelId, input.uploads) : []);
    // The sender's watermark setting as it stands now, kept with each file, as a plain send does.
    const files = input.viewOnce?.length
        ? sealedViewOnce(claimed, input.viewOnce, { watermark: await senderWatermark(userId), fromPhone: input.fromPhone === true })
        : claimed;
    const id = await sendClaimed(preclaimed ? [] : files, () => messages.send(
        { id: userId },
        { channelId: input.channelId, body: "", clientKey: input.clientKey, parentId: input.parentId ?? null },
        files,
        input.replyToId ? { messageId: input.replyToId, forwarded: false } : null,
        input.poll
            ? {
                  options: Array.from({ length: input.poll.options }, () => ""),
                  multiple: input.poll.multiple,
                  hideResults: input.poll.hideResults,
                  anonymous: input.poll.anonymous,
                  closesAt: core.pollClosesAt(input.poll.hours)
              }
            : null,
        null,
        // The title is in the seal: the row keeps none, and the forum's list names it in each reader's browser.
        input.forum ? { title: "", tagIds: [...input.forum.tagIds] } : null,
        {
            e2eeCiphertext: owned(input.ciphertext),
            e2eeEpoch: input.epoch,
            e2eeSenderLeaf: input.senderLeaf,
            e2eeDevice: input.device,
            e2eeSignature: owned(input.signature),
            e2eeSignatureKey: owned(signatureKey)
        }
    ));
    // Polar is never asked here: it reads nothing sealed (`apps-off.ts`, BUG-0079).
    return id;
}

/**
 * The sealed files a message names, claimed from what `userId` staged in the
 * conversation, under every rule the plain upload and send apply: allowed to
 * attach, files allowed here, and no more than the conversation takes. A
 * plain upload is never claimed here, nor a sealed one by the plain send.
 */
export async function sealedFiles(userId: string, channelId: string, uploads: readonly string[]): Promise<StoredAttachment[]> {
    const rules = await rulesForChannel(channelId);
    if (!(await can(userId, "chat.attach")) || rules.maxAttachments === 0 || uploads.length > rules.maxAttachments) throw new SealedRefusal("filesRefused");
    try {
        return await claimUploads(userId, channelId, uploads, undefined, true);
    } catch (caught) {
        if (caught instanceof UploadRefused) throw new SealedRefusal("filesRefused");
        throw caught;
    }
}

/** Whether these view-once choices each name a different one of `uploads` files. */
export function viewOnceFits(choices: readonly ViewOnceChoice[], uploads: number): boolean {
    const seen = new Set<number>();
    for (const choice of choices) {
        if (choice.index >= uploads || seen.has(choice.index)) return false;
        seen.add(choice.index);
    }
    return true;
}

/**
 * Sealed files marked to be seen once, the way the plain send marks its own:
 * the timer, the watermark kept with the file, never covered, and the camera
 * or gallery only when the phone app said so. Its type is in the seal, so the
 * server cannot tell a text from a photo here; a text is sent with no source.
 */
export function sealedViewOnce(
    files: readonly StoredAttachment[],
    choices: readonly ViewOnceChoice[],
    sender: { readonly watermark: boolean; readonly fromPhone: boolean }
): StoredAttachment[] {
    const once = new Map(choices.map((choice) => [choice.index, choice]));
    return files.map((file, at) => {
        const choice = once.get(at);
        if (!choice) return file;
        return {
            ...file,
            spoiler: false,
            viewOnce: true,
            viewSeconds: choice.seconds,
            captured: sender.fromPhone ? (choice.captured ?? null) : null,
            watermark: sender.watermark
        };
    });
}

/** Send with claimed files; a send that fails takes their bytes off the storage rather than leaving them to nobody. */
async function sendClaimed(files: readonly StoredAttachment[], send: () => Promise<string>): Promise<string> {
    try {
        return await send();
    } catch (caught) {
        if (files.length) await removeStoredFiles(files).catch((error: unknown) => console.error("chat: sealed files of a failed send were not removed:", error));
        throw caught;
    }
}

/** A new version of one of the caller's sealed messages (validated by `mlsBody`). */
export interface SealedEdit {
    channelId: string;
    device: string;
    messageId: string;
    epoch: bigint;
    senderLeaf: number;
    /** The version this one is: the stored one's revision plus one. */
    revision: number;
    ciphertext: Uint8Array;
    signature: Uint8Array;
}

/**
 * Who may write over a sealed message: a person, every check a plain edit
 * makes; Polar, only its own sealed answer, signed by the device that posted
 * it, in its conversation - what its "Try again" rewrites. A webhook edits
 * nothing.
 */
async function rewritableSealed(userId: string, input: SealedEdit): Promise<{ message: { channelId: string }; rules: { keepEditHistory: boolean } }> {
    const service = serviceKind(userId);
    if (!service) return messages.requireRewritable({ id: userId }, input.messageId);
    const message =
        service === "polar"
            ? await prisma.chatMessage.findFirst({
                  where: { id: input.messageId, channelId: input.channelId, authorId: null, agent: POLAR_SERVICE, e2eeDevice: input.device, deletedAt: null },
                  select: { channelId: true }
              })
            : null;
    if (!message) throw new SealedRefusal("notSealed");
    return { message, rules: { keepEditHistory: Boolean((await rulesForChannel(message.channelId)).keepEditHistory) } };
}

/** Replace the sealed content of one of `userId`'s messages, keeping the version it replaces where history is kept; answers the edit's time. */
export async function editSealed(userId: string, input: SealedEdit): Promise<Date> {
    const { message, rules } = await rewritableSealed(userId, input);
    const [stored, device, group] = await Promise.all([
        prisma.chatMessage.findUnique({
            where: { id: input.messageId },
            select: {
                clientKey: true,
                e2eeCiphertext: true,
                e2eeEpoch: true,
                e2eeSenderLeaf: true,
                e2eeDevice: true,
                e2eeSignature: true,
                e2eeSignatureKey: true,
                e2eeRevision: true
            }
        }),
        prisma.mlsDevice.findUnique({ where: { userId_device: { userId, device: input.device } }, select: { signatureKey: true } }),
        prisma.mlsGroup.findUnique({ where: { channelId: input.channelId }, select: { epoch: true } })
    ]);
    // A plain message is edited in the clear, by `messages.edit`; one in another conversation is not this one's.
    if (message.channelId !== input.channelId || !stored?.clientKey || stored.e2eeEpoch == null) throw new SealedRefusal("notSealed");
    if (!device) throw new SealedRefusal("unknownDevice");
    if (!group) throw new SealedRefusal("unknownGroup");
    if (input.epoch > group.epoch) throw new SealedRefusal("futureEpoch");
    // Never under a key older than the group's current one, nor than the one it replaces: a member removed since could read that one.
    if (input.epoch < group.epoch || input.epoch < stored.e2eeEpoch) throw new SealedRefusal("olderEpoch");
    // Exactly the next version: an older one would replace a newer, a skipped one leaves a gap nobody signed.
    const replaced = stored.e2eeRevision ?? null;
    if (input.revision !== (replaced ?? 0) + 1) throw new SealedRefusal("staleRevision");
    const binding = { conversationId: input.channelId, epoch: input.epoch, messageId: stored.clientKey, senderLeaf: input.senderLeaf, revision: input.revision };
    const signatureKey = new Uint8Array(device.signatureKey);
    if (!(await content.verifyMessageSignature(signatureKey, binding, input.ciphertext, input.signature))) throw new SealedRefusal("badSignature");
    const editedAt = new Date();
    await prisma.$transaction(async (tx) => {
        if (rules.keepEditHistory)
            await tx.chatMessageEdit.create({
                data: {
                    messageId: input.messageId,
                    body: "",
                    replacedAt: editedAt,
                    e2eeCiphertext: stored.e2eeCiphertext,
                    e2eeEpoch: stored.e2eeEpoch,
                    e2eeSenderLeaf: stored.e2eeSenderLeaf,
                    e2eeDevice: stored.e2eeDevice,
                    e2eeSignature: stored.e2eeSignature,
                    e2eeSignatureKey: stored.e2eeSignatureKey,
                    e2eeRevision: replaced
                }
            });
        // Only from the revision read above: an edit that landed in between leaves this one nothing to move.
        const moved = await tx.chatMessage.updateMany({
            where: { id: input.messageId, e2eeRevision: replaced },
            data: {
                e2eeCiphertext: owned(input.ciphertext),
                e2eeEpoch: input.epoch,
                e2eeSenderLeaf: input.senderLeaf,
                e2eeDevice: input.device,
                e2eeSignature: owned(input.signature),
                e2eeSignatureKey: owned(signatureKey),
                e2eeRevision: input.revision,
                editedAt,
                translation: Prisma.DbNull
            }
        });
        if (moved.count !== 1) throw new SealedRefusal("staleRevision");
    });
    publishChatChange({ channelId: input.channelId, kind: "posted", actorId: userId, messageIds: [input.messageId] });
    return editedAt;
}

export { conversationSealed } from "./sealed-conversation";

/** One stored sealed message, as a reader opens it. */
/** Polar's or a webhook's name on its message, as on its plain ones. */
async function serviceAuthor(kind: ServiceKind, channelId: string, device: string) {
    // The game bridge reads what a game shows and posts nothing.
    if (kind === "game") throw new SealedRefusal("unknownDevice");
    // The service name is the `agent` Polar's plain answers carry (`POLAR_AGENT`), so both draw alike.
    if (kind === "polar") return { agent: POLAR_SERVICE, authorLabel: "Polar", webhookId: null }; // i18n-ignore: a name
    // A webhook's device is its id without dashes (`serviceDevice`); it posts only in its own channel.
    const hooks = await prisma.chatWebhook.findMany({ where: { channelId }, select: { id: true, name: true }, take: 100 });
    const hook = hooks.find((h) => serviceDevice(h.id) === device);
    if (!hook) throw new SealedRefusal("unknownDevice");
    return { agent: null, authorLabel: hook.name, webhookId: hook.id };
}

/** A service member's sealed message: no author, the service's name, the sealed columns. */
async function postAsService(kind: ServiceKind, input: SealedSend, signatureKey: Uint8Array): Promise<string> {
    const author = await serviceAuthor(kind, input.channelId, input.device);
    // `authorId` is null, so the (authorId, clientKey) key cannot catch a retry: look first.
    const earlier = await prisma.chatMessage.findFirst({
        where: { channelId: input.channelId, authorId: null, clientKey: input.clientKey, e2eeDevice: input.device },
        select: { id: true }
    });
    if (earlier) return earlier.id;
    const now = new Date();
    const expiresAt = await expiryForChannel(input.channelId, now);
    const id = await prisma.$transaction(async (tx) => {
        const message = await tx.chatMessage.create({
            data: {
                channelId: input.channelId,
                authorId: null,
                kind: "text",
                body: "",
                ...author,
                clientKey: input.clientKey,
                replyToId: input.replyToId ?? null,
                parentId: input.parentId ?? null,
                ...(expiresAt ? { expiresAt } : {}),
                e2eeCiphertext: owned(input.ciphertext),
                e2eeEpoch: input.epoch,
                e2eeSenderLeaf: input.senderLeaf,
                e2eeDevice: input.device,
                e2eeSignature: owned(input.signature),
                e2eeSignatureKey: owned(signatureKey)
            },
            select: { id: true, createdAt: true }
        });
        await tx.chatChannel.update({ where: { id: input.channelId }, data: { lastMessageAt: message.createdAt } });
        if (input.parentId)
            await tx.chatMessage.update({ where: { id: input.parentId }, data: { replyCount: { increment: 1 }, lastReplyAt: message.createdAt } });
        await unhideOnMessage(tx, input.channelId, null, message.createdAt);
        return message.id;
    });
    publishChatChange({ channelId: input.channelId, kind: "posted", actorId: "" });
    return id;
}

export interface SealedRow {
    id: string;
    authorId: string | null;
    /** The account the signing device belongs to: the author, or the service a row with none came from. */
    signer: string | null;
    clientKey: string;
    device: string;
    epoch: bigint;
    senderLeaf: number;
    /** Which version the content is: 0 as sent, one more per edit. */
    revision: number;
    /** When the version handed out was stored by an edit; null for one never edited. */
    editedAt: Date | null;
    ciphertext: Uint8Array;
    signature: Uint8Array;
    signatureKey: Uint8Array;
}

/**
 * The sealed content of these messages that `userId` may see, in a
 * conversation the caller already checked it reaches. Messages that are not
 * sealed, or not visible to it, are left out.
 */
/** A sealed row as it travels to the browser (the `read-sealed` answer, and beside a page of messages). */
export interface SealedWireJson {
    readonly id: string;
    readonly authorId: string | null;
    readonly signer: string | null;
    readonly clientKey: string;
    readonly device: string;
    readonly epoch: string;
    readonly senderLeaf: number;
    readonly revision: number;
    readonly editedAt?: string;
    readonly ciphertext: string;
    readonly signature: string;
    readonly signatureKey: string;
}

const wireText = (value: Uint8Array) => Buffer.from(value).toString("base64url");

export function sealedWire(r: SealedRow): SealedWireJson {
    return {
        id: r.id,
        authorId: r.authorId,
        signer: r.signer,
        clientKey: r.clientKey,
        device: r.device,
        epoch: r.epoch.toString(),
        senderLeaf: r.senderLeaf,
        revision: r.revision,
        ...(r.editedAt ? { editedAt: r.editedAt.toISOString() } : {}),
        ciphertext: wireText(r.ciphertext),
        signature: wireText(r.signature),
        signatureKey: wireText(r.signatureKey)
    };
}

export async function readSealed(userId: string, channelId: string, ids: readonly string[]): Promise<SealedRow[]> {
    const wanted = [...new Set(ids)].slice(0, MAX_SEALED_READ);
    if (!wanted.length) return [];
    const rows = await prisma.chatMessage.findMany({
        where: { channelId, id: { in: wanted }, deletedAt: null },
        select: {
            id: true,
            authorId: true,
            agent: true,
            webhookId: true,
            clientKey: true,
            expiresAt: true,
            audience: true,
            e2eeCiphertext: true,
            e2eeEpoch: true,
            e2eeSenderLeaf: true,
            e2eeDevice: true,
            e2eeSignature: true,
            e2eeSignatureKey: true,
            e2eeRevision: true,
            editedAt: true
        },
        take: MAX_SEALED_READ
    });
    const now = Date.now();
    return rows.flatMap((row) => {
        const visible = (!row.expiresAt || row.expiresAt.getTime() > now) && (!row.audience?.length || row.audience.includes(userId));
        const { clientKey, e2eeCiphertext, e2eeEpoch, e2eeSenderLeaf, e2eeDevice, e2eeSignature, e2eeSignatureKey } = row;
        if (!visible || !clientKey || !e2eeCiphertext || e2eeEpoch == null || e2eeSenderLeaf == null || !e2eeDevice || !e2eeSignature || !e2eeSignatureKey)
            return [];
        return [
            {
                id: row.id,
                authorId: row.authorId,
                signer: row.authorId ?? (row.agent === POLAR_SERVICE ? POLAR_SERVICE_ID : row.webhookId ? WEBHOOK_SERVICE_ID : null),
                clientKey,
                device: e2eeDevice,
                epoch: e2eeEpoch,
                senderLeaf: e2eeSenderLeaf,
                revision: row.e2eeRevision ?? 0,
                editedAt: row.editedAt ?? null,
                ciphertext: new Uint8Array(e2eeCiphertext),
                signature: new Uint8Array(e2eeSignature),
                signatureKey: new Uint8Array(e2eeSignatureKey)
            }
        ];
    });
}
