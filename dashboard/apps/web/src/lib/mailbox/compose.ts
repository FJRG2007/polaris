/**
 * Writing, saving, scheduling, unsending and finally sending.
 *
 * One idea holds the whole file together: **everything leaves through the queue.**
 * Pressing Send does not open a socket - it writes a draft with an hour on it
 * and lets the queue take it. Send later is the same row with a later hour, and
 * Undo is clearing the hour before it arrives. Without that, "undo send" is a
 * second code path that has to know how to unpick a message that may already be
 * gone, which is the version of this feature that loses mail.
 *
 * The hour is usually a few seconds away. A timer in this process picks it up at
 * the second, and the scheduled sweep is the safety net for anything a restart
 * dropped - so a message queued a moment before a deploy is late rather than
 * lost.
 */

import { findFolderForRole } from "./folder-roles";
import { prisma } from "@polaris/db";
import { publishMail } from "./live";
import * as core from "@polaris/core";
import { refreshThreads, syncFolderNow } from "./sync";
import type { ImapFlow } from "imapflow";
import type { Prisma } from "@polaris/db";
import { readMailPreferences } from "./prefs";
import { rememberContacts } from "./contacts";
import { MailAuthError } from "./credentials";
import { recordCredentialRefusal } from "./refused";
import { readUpload, attachUploads, releaseDraftUploads } from "./uploads";
import { addressesFrom, asJson, stringsFrom } from "./json";
import { withImap, type MailConnectionSource } from "./imap";
import { ACCOUNT_COLUMNS, MailAccessError, ownedAccount } from "./access";
import { delegateSender } from "./delegate";
import { accountSignatureText } from "./signature-html";
import { recordGrantUse } from "@/lib/access/grants";
import { composeMime, sendMime, MailRejectedError, type OutgoingMessage } from "./send";
import {
    announcePartial,
    announceUnsent,
    recordSend,
    recordSentCopy,
    type MailSentCopy
} from "./delivery";

/** What the composer sends up. */
export interface ComposeInput {
    readonly accountId: string;
    readonly identityId: string | null;
    readonly to: readonly core.MailAddress[];
    readonly cc: readonly core.MailAddress[];
    readonly bcc: readonly core.MailAddress[];
    readonly replyTo: string;
    readonly subject: string;
    readonly body: string;
    readonly attachmentIds: readonly string[];
    readonly inReplyToId: string | null;
    readonly forward: boolean;
    readonly sendAt: Date | null;
    readonly requestReceipt: boolean;
    readonly draftId: string | null;
    /** One emoji when this is a reaction to `inReplyToId` - see
     *  `mail-reaction` in core. Absent for an ordinary message. */
    readonly reaction?: string;
}

/**
 * Write down what is being composed, without sending it.
 *
 * Called constantly - every few seconds while somebody types - so it is one
 * upsert and no server round trip. The copy on the mail server's own Drafts
 * folder is deliberately not written here: appending on every keystroke would
 * leave a trail of half-written messages in everybody's Drafts, which is what
 * clients that do it are complained about for. It is written when the composer
 * closes.
 */
export async function saveDraft(
    userId: string,
    input: ComposeInput,
    /** Somebody the mailbox is lent to, writing from it; null is its holder.
     *  `userId` is the holder either way - see `delegate-act`, the only
     *  caller that passes one, after asking the grant. */
    authorId: string | null = null
): Promise<string> {
    await ownedAccount(userId, input.accountId);
    // The address it goes from belongs to the mailbox it goes through: an
    // identity of another mailbox would put one address on the From line of a
    // message sent by a different one.
    if (input.identityId) {
        const identity = await prisma.mailIdentity.findFirst({
            where: { id: input.identityId, accountId: input.accountId },
            select: { id: true }
        });
        if (!identity) throw new MailAccessError();
    }
    const ancestry = await ancestryFor(userId, input.inReplyToId);

    const data = {
        accountId: input.accountId,
        authorId,
        identityId: input.identityId,
        toJson: asJson(input.to),
        ccJson: asJson(input.cc),
        bccJson: asJson(input.bcc),
        subject: input.subject,
        body: input.body,
        replyTo: input.replyTo,
        inReplyToId: input.inReplyToId,
        inReplyToHeader: ancestry.inReplyTo,
        references: asJson(ancestry.references),
        forward: input.forward,
        requestReceipt: input.requestReceipt,
        reaction: input.reaction ?? "",
        state: "draft",
        failure: "",
        // Somebody editing a message the server refused has changed it, so the
        // refusal is no longer about what is in front of them. Left set, it
        // would keep the sweep off a message they went on to send.
        permanent: false
    };

    const draft = input.draftId
        ? await prisma.mailDraft.update({
              where: { id: await ownedDraftId(userId, input.draftId, authorId) },
              data,
              select: { id: true }
          })
        : await prisma.mailDraft.create({ data, select: { id: true } });

    await attachUploads(userId, draft.id, input.attachmentIds);
    return draft.id;
}

/**
 * Put a message in the queue.
 *
 * Answers with the draft id, so the composer can offer Undo against it without
 * a second lookup, and with the moment it will actually go, so the screen can
 * count down rather than guess.
 */
export async function queueSend(
    userId: string,
    input: ComposeInput,
    authorId: string | null = null
): Promise<{ draftId: string; sendAt: Date }> {
    const draftId = await saveDraft(userId, input, authorId);
    // A message somebody scheduled goes when they said. Everything else waits
    // out the reader's own undo window - see `mail-prefs`, where zero means Send
    // is final and is a choice somebody has to make rather than the default.
    const held = await readMailPreferences(authorId ?? userId);
    const sendAt = input.sendAt ?? new Date(Date.now() + held.undoSeconds * 1_000);
    await prisma.mailDraft.update({
        where: { id: draftId },
        data: { state: "queued", sendAt, attempts: 0, failure: "", permanent: false }
    });
    scheduleQueued(draftId, sendAt);
    publishMail({ accountId: input.accountId, kind: "sending", actorId: authorId ?? userId });
    return { draftId, sendAt };
}

/** How long a device's send key answers a replay: longer than any device is
 *  likely to keep retrying a send whose answer it lost. */
const SEND_KEY_DAYS = 30;

/** A replay of a send whose first attempt is still being taken: the device
 *  tries again a moment later, by which time it has its answer. */
export class SendInProgressError extends Error {}

/**
 * `queueSend` for a send a device kept offline and may send more than once:
 * the first one with its key is queued, every later one is answered with what
 * the first was queued as, and the message goes once. The key is claimed before
 * anything is written, so two replays racing each other cannot both queue it.
 */
export async function queueSendOnce(
    userId: string,
    input: ComposeInput,
    sendKey: string
): Promise<{ draftId: string; sendAt: Date }> {
    const now = new Date();
    await prisma.mailSendKey.deleteMany({ where: { expiresAt: { lt: now } } });
    try {
        await prisma.mailSendKey.create({
            data: { key: sendKey, userId, expiresAt: new Date(now.getTime() + SEND_KEY_DAYS * 86_400_000) }
        });
    } catch (caught) {
        if ((caught as { code?: string } | null)?.code !== "P2002") throw caught;
        const taken = await prisma.mailSendKey.findUnique({ where: { key: sendKey } });
        // Somebody else's key answers as a message that is not there.
        if (!taken || taken.userId !== userId) throw new MailAccessError();
        if (!taken.draftId || !taken.sendAt) throw new SendInProgressError();
        return { draftId: taken.draftId, sendAt: taken.sendAt };
    }
    try {
        const queued = await queueSend(userId, input);
        await prisma.mailSendKey.update({
            where: { key: sendKey },
            data: { draftId: queued.draftId, sendAt: queued.sendAt }
        });
        return queued;
    } catch (caught) {
        // Not taken: the next attempt starts over.
        await prisma.mailSendKey.delete({ where: { key: sendKey } }).catch(() => undefined);
        throw caught;
    }
}

/**
 * `saveDraft` for a composer that may write the same draft more than once
 * without ever hearing back - a draft kept on a device while Polaris could not
 * be reached, saved again when it answers.
 *
 * The key names the draft before it has an id: the first save claims it and
 * creates the draft, every later one writes over that same draft. A draft
 * that has moved on - queued, sending, sent - is left as it is: words kept on
 * a device are older than a message somebody went on to send.
 */
export async function saveDraftOnce(
    userId: string,
    input: ComposeInput,
    draftKey: string
): Promise<string> {
    if (input.draftId) {
        const id = await ownedDraftId(userId, input.draftId);
        return (await stillADraft(id)) ? saveDraft(userId, { ...input, draftId: id }) : id;
    }
    const now = new Date();
    await prisma.mailSendKey.deleteMany({ where: { expiresAt: { lt: now } } });
    try {
        await prisma.mailSendKey.create({
            data: { key: draftKey, userId, expiresAt: new Date(now.getTime() + SEND_KEY_DAYS * 86_400_000) }
        });
    } catch (caught) {
        if ((caught as { code?: string } | null)?.code !== "P2002") throw caught;
        const taken = await prisma.mailSendKey.findUnique({ where: { key: draftKey } });
        if (!taken || taken.userId !== userId) throw new MailAccessError();
        if (!taken.draftId) throw new SendInProgressError();
        const id = await ownedDraftId(userId, taken.draftId);
        return (await stillADraft(id)) ? saveDraft(userId, { ...input, draftId: id }) : id;
    }
    try {
        const draftId = await saveDraft(userId, input);
        await prisma.mailSendKey.update({ where: { key: draftKey }, data: { draftId } });
        return draftId;
    } catch (caught) {
        await prisma.mailSendKey.delete({ where: { key: draftKey } }).catch(() => undefined);
        throw caught;
    }
}

/** Whether a draft is still being written, rather than queued or gone out. */
async function stillADraft(draftId: string): Promise<boolean> {
    const draft = await prisma.mailDraft.findUnique({ where: { id: draftId }, select: { state: true } });
    return draft?.state === "draft";
}

/**
 * Take it back out of the queue.
 *
 * Only possible while it is still queued: a message being sent, or sent, is
 * somebody else's now. The screen stops offering Undo the moment the countdown
 * reaches zero for exactly this reason, and this refuses anyway, because the
 * screen's clock and this one's are not the same clock.
 */
export async function cancelSend(
    userId: string,
    draftId: string,
    authorId: string | null = null
): Promise<boolean> {
    const id = await ownedDraftId(userId, draftId, authorId);
    const undone = await prisma.mailDraft.updateMany({
        where: { id, state: "queued" },
        data: { state: "draft", sendAt: null }
    });
    return undone.count > 0;
}

/**
 * Skip what is left of the wait and send it now.
 *
 * Still through the queue: the hour moves to now and the timer is set for it, so
 * the claim in `deliverQueued` is what decides who sends it, exactly as when the
 * wait runs out. Only possible while it is still queued - a message already on
 * its way has nothing left to skip.
 */
export async function sendNow(
    userId: string,
    draftId: string,
    authorId: string | null = null
): Promise<boolean> {
    const id = await ownedDraftId(userId, draftId, authorId);
    const now = new Date();
    const moved = await prisma.mailDraft.updateMany({
        where: { id, state: "queued" },
        data: { sendAt: now }
    });
    if (moved.count === 0) return false;
    scheduleQueued(id, now);
    return true;
}

/** The draft, if it is on one of this person's mailboxes and was written by
 *  `authorId` - null being the holder, so neither side reaches the other's. */
async function ownedDraftId(
    userId: string,
    draftId: string,
    authorId: string | null = null
): Promise<string> {
    const draft = await prisma.mailDraft.findFirst({
        where: { id: draftId, account: { userId }, authorId },
        select: { id: true }
    });
    if (!draft) throw new MailAccessError("That draft is not yours.");
    return draft.id;
}

/** The headers that keep a reply in its conversation. */
async function ancestryFor(
    userId: string,
    inReplyToId: string | null
): Promise<{ inReplyTo: string; references: string[] }> {
    if (!inReplyToId) return { inReplyTo: "", references: [] };
    const parent = await prisma.mailMessage.findFirst({
        where: { id: inReplyToId, account: { userId } },
        select: { messageId: true, references: true, inReplyTo: true }
    });
    if (!parent?.messageId) return { inReplyTo: "", references: [] };
    const listed = stringsFrom(parent.references).map(core.bareMessageId).filter(Boolean);
    // A parent with no References but an In-Reply-To answered one message, and
    // RFC 5322 3.6.4 has that id stand in for the chain - without it the reply
    // reaches clients that thread by References as the start of a conversation.
    const answered = core.bareMessageId(parent.inReplyTo);
    const held = listed.length > 0 ? listed : answered ? [answered] : [];
    return {
        inReplyTo: `<${parent.messageId}>`,
        // The whole chain, oldest first, with this message's own id last. A
        // client that drops the middle of it is what breaks a long thread in
        // everybody else's mailbox.
        references: [...held, parent.messageId].map((id) => `<${id}>`)
    };
}

/* -------------------------------------------------------------------------- */
/* Actually sending                                                            */
/* -------------------------------------------------------------------------- */

/** Timers for messages queued in this process. The sweep is the safety net; this
 *  is what makes a ten-second undo window feel like ten seconds. */
const TIMERS = Symbol.for("polaris.mail.timers");

/** How many times a server that keeps failing to take a message is asked again
 *  before Polaris says so and stops. Past this the queue is hammering somebody's
 *  mail server, and the writer has been watching a message "wait to go out" for
 *  long enough to deserve being told it is not going. */
const MAX_SEND_ATTEMPTS = 5;

function timers(): Map<string, NodeJS.Timeout> {
    const holder = globalThis as { [TIMERS]?: Map<string, NodeJS.Timeout> };
    if (!holder[TIMERS]) holder[TIMERS] = new Map();
    return holder[TIMERS];
}

/** Wake up for this one at its hour, where the hour is close enough to be worth
 *  holding a timer for. Anything further out is the sweep's. */
function scheduleQueued(draftId: string, sendAt: Date): void {
    const delay = sendAt.getTime() - Date.now();
    if (delay > 10 * 60 * 1000) return;
    const held = timers();
    clearTimeout(held.get(draftId));
    held.set(
        draftId,
        setTimeout(
            () => {
                held.delete(draftId);
                void deliverQueued(draftId).catch(() => undefined);
            },
            Math.max(0, delay)
        )
    );
}

/**
 * Send one queued message.
 *
 * The state moves to `sending` in a conditional update, which is what stops the
 * timer and the sweep both sending it: whichever gets there first is the one
 * that finds a row to move, and the other finds none.
 */
export async function deliverQueued(draftId: string): Promise<boolean> {
    const claimed = await prisma.mailDraft.updateMany({
        where: { id: draftId, state: "queued" },
        data: { state: "sending", attempts: { increment: 1 } }
    });
    if (claimed.count === 0) return false;

    const draft = await prisma.mailDraft.findUnique({
        where: { id: draftId },
        select: DRAFT_COLUMNS
    });
    if (!draft) return false;

    const account = await prisma.mailAccount.findUnique({
        where: { id: draft.accountId },
        select: SENDER_COLUMNS
    });
    if (!account) return false;

    // Written by somebody the mailbox is lent to: the grant is asked again now,
    // not when they pressed Send, so taking it back stops a message still
    // waiting out its undo window or its scheduled hour.
    let delegate: Awaited<ReturnType<typeof delegateSender>> = null;
    try {
        delegate = draft.authorId ? await delegateSender(draft.authorId, account.id) : null;
    } catch (caught) {
        console.warn("polaris: could not check a delegated send's grant:", caught);
        await prisma.mailDraft.update({
            where: { id: draft.id },
            data: {
                state: "failed",
                failure:
                    "Not sent yet. Polaris could not check this mailbox is still shared, and will try again.",
                permanent: false
            }
        });
        publishMail({
            accountId: account.id,
            kind: "sending",
            actorId: draft.authorId ?? account.userId
        });
        return false;
    }
    if (draft.authorId && !delegate) {
        await prisma.mailDraft.update({
            where: { id: draft.id },
            data: {
                state: "failed",
                failure: "Not sent. This mailbox is no longer shared with you.",
                permanent: true,
                sendAt: null
            }
        });
        await recordGrantUse({
            grantId: null,
            subjectType: "mail.mailbox",
            subjectId: account.id,
            targetType: "mail.draft",
            targetId: draft.id,
            userId: draft.authorId,
            action: "send",
            outcome: "refused",
            reason: "no longer shared"
        });
        publishMail({ accountId: account.id, kind: "sending", actorId: draft.authorId });
        return false;
    }

    /**
     * Whether the outgoing server has taken the message.
     *
     * Past that point the message is somebody else's, and nothing that goes
     * wrong afterwards - filing a copy, noting a contact, tidying the draft -
     * may put it back in the queue: a draft marked failed after it went is a
     * draft the sweep sends a second time, to the same people.
     */
    let gone = false;
    let sentCopy: { readonly messageId: string; readonly copy: MailSentCopy } | null = null;
    try {
        const written = await outgoingFromDraft(draft, account, { signature: true });
        // On the holder's behalf unless they chose otherwise: From stays their
        // address, Sender names who wrote it, and the envelope and the outgoing
        // server are the mailbox's own either way.
        const message =
            delegate && !account.delegateSendAs ? { ...written, sender: delegate.sender } : written;
        const composed = await composeMime(message);
        const outcome = await sendMime(account, message, composed.mime);
        gone = true;
        if (delegate && draft.authorId) {
            await recordGrantUse({
                grantId: delegate.grantId,
                subjectType: "mail.mailbox",
                subjectId: account.id,
                targetType: "mail.message",
                targetId: composed.messageId,
                userId: draft.authorId,
                action: account.delegateSendAs ? "send as" : "send on behalf",
                outcome: "done"
            });
        }
        // Written before anything else that can fail, because from here on the
        // message exists in the world and this row is the only thing that knows
        // it - including for the report that may come back about it days later.
        const deliveryId = await recordSend({
            accountId: account.id,
            messageId: composed.messageId,
            subject: message.subject,
            to: message.to,
            refused: outcome.refused,
            probe: draft.probe
        });
        sentCopy = {
            messageId: composed.messageId,
            copy: await fileInSent(account, composed.mime)
        };
        await recordSentCopy(deliveryId, account.id, sentCopy.copy);
        // The quietest way to lose mail: the server took the message for
        // somebody, so it is in Sent and the composer closed, and the people it
        // refused are in a list nobody read.
        if (outcome.refused.length > 0) {
            await announcePartial(
                account.id,
                draft.subject,
                core.partialSendSentence(outcome.refused),
                draft.authorId
            ).catch(() => undefined);
        }
        await rememberContacts(account.id, "sent", {
            from: [message.from],
            to: message.to,
            cc: message.cc
        });

        // Gone means gone: the row is the queue entry, not a record of what was
        // sent. What was sent is in the Sent folder, which is where somebody
        // looks for it - and so is its copy in Drafts, which goes with it.
        // Its files first: the rows cascade with the draft, the bytes do not.
        await releaseDraftUploads([draft.id]);
        await prisma.mailDraft.delete({ where: { id: draft.id } });
        await removeDraftFromServer(account, draft.id);
        if (draft.inReplyToHeader) await markAnswered(account.id, draft.inReplyToHeader);
        await refreshThreads(account.id);
        publishMail({ accountId: account.id, kind: "sending", actorId: account.userId });
        pickUpSentCopy(account.id, sentCopy);
        return true;
    } catch (caught) {
        if (gone) {
            // Sent. Whatever failed after it is logged and the queue entry goes,
            // so the sweep never finds it again.
            console.warn("polaris: a message went, and tidying up after it failed:", caught);
            await releaseDraftUploads([draft.id]).catch(() => undefined);
            await prisma.mailDraft.deleteMany({ where: { id: draft.id } }).catch(() => undefined);
            publishMail({ accountId: draft.accountId, kind: "sending", actorId: account.userId });
            pickUpSentCopy(account.id, sentCopy);
            return true;
        }
        const auth = caught instanceof MailAuthError;
        // The same refusal a sync would have found, and it is said the same
        // way: the mailbox pauses and its owner is told once. The queue then
        // leaves this message alone until the credential works again.
        if (auth) {
            await recordCredentialRefusal(account.id, caught.message, {
                grantRefused: caught.grantRefused
            }).catch(() => undefined);
        }

        /**
         * Whether anything will ever try this again, and what the writer is
         * told.
         *
         * A server answering 5xx has decided. Retrying it sends the same
         * rejection to the same people four more times, and - far worse - the
         * screen goes on saying the message is waiting to go out while it is
         * not going anywhere. So a final refusal clears the hour, which is what
         * every sweep selects on, and says what the server said.
         */
        const rejected = caught instanceof MailRejectedError;
        // Out of tries counts as final too. A message the sweep will not pick up
        // again has to say so: `permanent` is what every screen reads as "this
        // is not going anywhere by itself", and a draft sitting at five attempts
        // with the flag clear would go on claiming it was waiting to go out.
        const spent = draft.attempts >= MAX_SEND_ATTEMPTS;
        const permanent = (rejected && caught.failure.verdict === "permanent") || spent;
        const said = auth
            ? caught.message
            : rejected
              ? caught.message
              : "Not sent yet. Polaris could not reach the outgoing server, and will try again.";
        const failure =
            spent && !(rejected && caught.failure.verdict === "permanent")
                ? `${said.replace(/ (Polaris will try again|and will try again)\.$/, ".")} Polaris has stopped trying after ${MAX_SEND_ATTEMPTS} attempts.`
                : said;
        await prisma.mailDraft.update({
            where: { id: draft.id },
            data: { state: "failed", failure, permanent, ...(permanent ? { sendAt: null } : {}) }
        });
        if (permanent) {
            await announceUnsent(account.id, draft.subject, failure, draft.authorId).catch(
                () => undefined
            );
        }
        publishMail({ accountId: draft.accountId, kind: "sending", actorId: account.userId });
        return false;
    }
}

/**
 * Put a message the server refused back in the queue, once.
 *
 * The claim is the conditional update: a message is only ever moved out of
 * `failed`, so two presses of Try again - or a press and a sweep arriving
 * together - find one row to move between them and the other finds none. That is
 * the same lock `deliverQueued` uses, for the same reason: this is the button
 * whose bug is sending somebody's message twice.
 */
export async function retrySend(
    userId: string,
    draftId: string,
    authorId: string | null = null
): Promise<boolean> {
    const id = await ownedDraftId(userId, draftId, authorId);
    const now = new Date();
    const moved = await prisma.mailDraft.updateMany({
        where: { id, state: "failed" },
        // The attempt count starts again: this is a person deciding, not the
        // sweep giving up slowly, and a message refused for a reason they have
        // now fixed deserves its tries back.
        data: { state: "queued", sendAt: now, failure: "", permanent: false, attempts: 0 }
    });
    if (moved.count === 0) return false;
    scheduleQueued(id, now);
    return true;
}

/** What a draft is read as, for sending it or for filing its copy. */
export const DRAFT_COLUMNS = {
    id: true,
    accountId: true,
    authorId: true,
    attempts: true,
    probe: true,
    subject: true,
    body: true,
    replyTo: true,
    toJson: true,
    ccJson: true,
    bccJson: true,
    inReplyToHeader: true,
    references: true,
    requestReceipt: true,
    reaction: true,
    identity: { select: { address: true, displayName: true, signature: true } },
    attachments: { select: { id: true } }
} as const;

/** The mailbox a draft goes from, with what building its From line needs. */
export const SENDER_COLUMNS = { ...ACCOUNT_COLUMNS, user: { select: { name: true } } } as const;

type DraftRow = Prisma.MailDraftGetPayload<{ select: typeof DRAFT_COLUMNS }>;
type SenderRow = Prisma.MailAccountGetPayload<{ select: typeof SENDER_COLUMNS }>;

/**
 * A draft, as the message it is.
 *
 * One builder for the two things a draft becomes - the message that is sent,
 * and the copy left in the server's Drafts folder - so the copy another client
 * opens is the message Polaris would have sent. The signature backstop is only
 * for sending: a draft's copy is what was written, and a signature added there
 * would be added again when somebody finishes it somewhere else.
 */
export async function outgoingFromDraft(
    draft: DraftRow,
    account: SenderRow,
    how: { signature: boolean }
): Promise<OutgoingMessage> {
    const attachments = [];
    for (const file of draft.attachments) {
        const held = await readUpload(account.userId, file.id);
        if (!held) continue;
        attachments.push({
            filename: held.name,
            contentType: held.contentType,
            content: held.bytes,
            ...(held.inline && held.contentId ? { cid: held.contentId } : {})
        });
    }
    const from: core.MailAddress = {
        name: draft.identity?.displayName || account.displayName || account.user.name,
        address: draft.identity?.address || account.address
    };
    const signature = draft.identity?.signature || accountSignatureText(account);
    // A sending address with a signature of its own signs with that one, as text.
    const signatureHtml =
        !draft.identity?.signature && account.signatureFormat === "html" && signature
            ? { html: account.signatureHtml, text: signature }
            : undefined;
    return {
        from,
        to: addressesFrom(draft.toJson),
        cc: addressesFrom(draft.ccJson),
        bcc: addressesFrom(draft.bccJson),
        replyTo: draft.replyTo,
        subject: draft.subject,
        // A reaction is one emoji and nothing else: a signature under it would
        // be the whole of what a client that cannot draw reactions shows.
        body:
            how.signature && !draft.reaction
                ? withSignature(draft.body, signature, {
                      above: account.signatureAboveQuote,
                      auto: account.signatureAuto,
                      answering: Boolean(draft.inReplyToHeader)
                  })
                : draft.body,
        ...(signatureHtml && !draft.reaction ? { signatureHtml } : {}),
        attachments,
        inReplyTo: draft.inReplyToHeader,
        references: stringsFrom(draft.references),
        requestReceipt: draft.requestReceipt,
        reaction: draft.reaction
    };
}

/**
 * The pause before each read of the Sent folder after a send.
 *
 * The first read is at once, which is all a copy Polaris filed itself needs. A
 * provider that files its own copy (Gmail) usually has it there within a second
 * or two, but not always by the time the first read arrives, so the folder is
 * read a few more times until the message is in it - and then left to the
 * ordinary passes, which find it anyway, just later.
 */
export const SENT_COPY_READS_MS: readonly number[] = [0, 2_000, 6_000, 15_000];

/**
 * Bring the message just sent into its conversation now, in the background.
 *
 * The listener that makes new mail instant only watches the inbox, so a sent
 * message used to wait for the next whole pass to be read out of Sent: a
 * reply showed up in the recipient's mailbox - and in a copied mailbox here -
 * before it showed up in the conversation it was written in. This reads Sent
 * alone through `syncFolderNow`, the same code a pass runs, so the row is the
 * one a pass would store (keyed on folder and uid, never written twice), the
 * thread is joined the same way, and the open tabs are told the same way.
 *
 * Never awaited by the send and never throws: the message has already gone,
 * and nothing here may hold up or undo that.
 */
function pickUpSentCopy(
    accountId: string,
    sent: { readonly messageId: string; readonly copy: MailSentCopy } | null
): void {
    // Without a copy there is nothing in Sent to find: none was filed, or the
    // mailbox has no Sent folder.
    if (!sent || (sent.copy !== "filed" && sent.copy !== "automatic")) return;
    void (async () => {
        const folder = await findFolderForRole(accountId, "sent");
        if (!folder) return;
        for (const wait of SENT_COPY_READS_MS) {
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            await syncFolderNow(accountId, folder.id);
            if (!sent.messageId) return;
            const held = await prisma.mailMessage.findFirst({
                where: { accountId, folderId: folder.id, messageId: sent.messageId },
                select: { id: true }
            });
            if (held) return;
        }
    })().catch((caught) => {
        console.warn("polaris: a sent message could not be read back from Sent:", caught);
    });
}

/**
 * Put the same bytes in Sent.
 *
 * Skipped where the service files its own copy - Gmail does, and appending a
 * second one is how a Gmail mailbox ends up with everything sent twice. Never
 * allowed to fail the send: the message has already gone, and telling somebody
 * it failed because a copy could not be filed would be a lie.
 *
 * What it does not do any more is swallow the answer. The copy is a convenience
 * to the send and the whole record to the sender: a mailbox quietly filing none
 * of what it sends is one where the reader eventually goes looking for a message
 * they know they wrote and concludes it was never sent. So which of the four
 * things happened is handed back, written on the delivery, and said once.
 */
async function fileInSent(
    account: MailConnectionSource & { id: string; appendToSent: boolean },
    mime: Buffer
): Promise<MailSentCopy> {
    if (!account.appendToSent) return "automatic";
    // Through the one place that decides which folder holds a role: with two
    // folders that both read as Sent, this is the one the provider itself uses.
    const sent = await findFolderForRole(account.id, "sent");
    if (!sent) return "none";
    try {
        await withImap(account, async (client) => {
            await client.append(sent.path, mime, ["\\Seen"]);
        });
        return "filed";
    } catch (caught) {
        // The server's own words name hosts and paths: logged, never shown.
        console.warn("polaris: a sent message could not be copied to Sent:", caught);
        return "failed";
    }
}

/* -------------------------------------------------------------------------- */
/* The copy in the server's Drafts folder                                      */
/* -------------------------------------------------------------------------- */

/**
 * Leave a copy of an unsent draft in the mail server's Drafts folder, replacing
 * the one left last time.
 *
 * So a message started here can be finished on a phone. Written when the
 * composer closes rather than as somebody types - appending on every keystroke
 * would leave a trail of half-written messages in the folder, which is what the
 * clients that do it are complained about for.
 *
 * The copy is found again by its Message-Id (`polarisDraftMessageId`), never by
 * the uid it was given: a folder whose uid validity moved hands that uid to
 * somebody else's message, and deleting by it would delete the wrong mail. A
 * mailbox with no Drafts folder is left alone - making a folder in somebody's
 * mailbox is not a default here - and nothing about the copy is ever allowed
 * to fail the draft itself, which is safe in Polaris either way.
 */
export async function fileDraftOnServer(userId: string, draftId: string): Promise<void> {
    const draft = await prisma.mailDraft.findFirst({
        // The holder's own drafts only: a delegate's half-written message is
        // theirs, and is not put in the holder's Drafts folder for them to find.
        where: { id: draftId, account: { userId }, authorId: null, state: "draft" },
        select: DRAFT_COLUMNS
    });
    if (!draft) return;
    const [account, folder] = await Promise.all([
        prisma.mailAccount.findUnique({ where: { id: draft.accountId }, select: SENDER_COLUMNS }),
        prisma.mailFolder.findFirst({
            where: { accountId: draft.accountId, role: "drafts" },
            select: { path: true }
        })
    ]);
    if (!account || !folder) return;

    try {
        const message = await outgoingFromDraft(draft, account, { signature: false });
        const composed = await composeMime(message, {
            messageId: `<${core.polarisDraftMessageId(draft.id)}>`,
            keepBcc: true
        });
        const uid = await withImap(account, async (client) => {
            await deleteCopies(client, folder.path, draft.id);
            const appended = await client.append(folder.path, composed.mime, ["\\Draft", "\\Seen"]);
            return appended && typeof appended === "object" && appended.uid ? appended.uid : null;
        });
        await prisma.mailDraft.update({
            where: { id: draft.id },
            data: { serverUid: uid === null ? null : BigInt(uid) }
        });
    } catch (caught) {
        // The server's own words name hosts and paths: logged, not shown.
        console.warn("polaris: a draft could not be copied to the mail server:", caught);
    }
}

/**
 * Take a draft's copy out of the server's Drafts folder: it was sent, or thrown
 * away. Best-effort for the same reason the copy is - the draft's fate here has
 * already been decided, and a copy that lingers is tidied the next time.
 */
export async function removeDraftFromServer(
    account: MailConnectionSource & { id: string },
    draftId: string
): Promise<void> {
    // The whole of it, the lookup included, never throws: this runs after a
    // message has been sent, where an error would put it back in the queue.
    try {
        const folder = await prisma.mailFolder.findFirst({
            where: { accountId: account.id, role: "drafts" },
            select: { path: true }
        });
        if (!folder) return;
        await withImap(account, (client) => deleteCopies(client, folder.path, draftId));
    } catch (caught) {
        console.warn("polaris: a draft's copy could not be removed from the mail server:", caught);
    }
}

/** Delete every copy of one draft in a folder, found by its Message-Id. */
async function deleteCopies(client: ImapFlow, path: string, draftId: string): Promise<void> {
    const lock = await client.getMailboxLock(path);
    try {
        const found = await client.search(
            { header: { "message-id": core.polarisDraftMessageId(draftId) } },
            { uid: true }
        );
        const uids = Array.isArray(found) ? found : [];
        if (uids.length > 0) await client.messageDelete(uids, { uid: true });
    } finally {
        lock.release();
    }
}

/** Mark the message this answered as answered, so the list draws the arrow. */
async function markAnswered(accountId: string, inReplyToHeader: string): Promise<void> {
    const messageId = core.bareMessageId(inReplyToHeader);
    if (!messageId) return;
    await prisma.mailMessage.updateMany({
        where: { accountId, messageId },
        data: { answered: true }
    });
}

/**
 * The line every client reads as "the signature starts here".
 *
 * Tolerant of the trailing space being eaten in transit, which some clients do,
 * and of a carriage return, which a body that came back from a mail server has.
 */
const SIGNATURE_LINE = /^-- ?\r?$/m;

/**
 * The signature, put where its owner wants it.
 *
 * Above the quoted history is what everybody expects; below is what a mailing
 * list expects, and the setting exists because both camps are certain. Nothing
 * else is ever added to a message here.
 *
 * This is the backstop for a draft that never passed through the composer - one
 * queued by another client, or restored from somewhere else. The composer puts
 * the signature in itself, so a body already carrying the two-hyphen line is
 * left exactly as it is; adding a second one is what the reader would see. The
 * mailbox's own answer to when a signature goes in unasked is obeyed here too,
 * so "only when I insert it" means nothing inserts it for them.
 */
function withSignature(
    body: string,
    signature: string,
    how: { readonly above: boolean; readonly auto: string; readonly answering: boolean }
): string {
    const trimmed = signature.trim();
    if (!trimmed) return body;
    if (how.auto === "never") return body;
    if (how.auto === "new" && how.answering) return body;
    if (SIGNATURE_LINE.test(body)) return body;
    const above = how.above;
    // The two-hyphen line is the convention every client recognizes as the start
    // of a signature, which is what lets them collapse it.
    const block = `-- \n${trimmed}`;
    const lines = body.split("\n");
    // Where the reply somebody wrote ends and the message they are replying to
    // begins: the attribution line the composer wrote, or failing that the first
    // quoted line. A message with no history has neither, and then both settings
    // put the signature in the same place - at the end.
    const quoteStart = above
        ? lines.findIndex((line) => line.startsWith(">") || /^On .* wrote:$/.test(line.trim()))
        : -1;
    if (quoteStart <= 0) return `${body}\n\n${block}`;
    return [...lines.slice(0, quoteStart), "", block, "", ...lines.slice(quoteStart)].join("\n");
}

/**
 * Everything whose hour has come, sent.
 *
 * The safety net for a restart, and what sends anything scheduled further out
 * than a timer was held for. A message that has failed several times is left
 * alone: the queue is not a place to hammer somebody's mail server from. Nor is
 * a mailbox whose server refused its credential - every retry would be another
 * failed sign-in - so its messages wait until the credential works again. Nor,
 * now, is a message the server refused for good: `permanent` is cleared only by
 * somebody pressing Try again, and retrying a 5xx only sends the same rejection
 * to the same people while the screen claims the message is on its way.
 */
export async function sweepDueSends(): Promise<number> {
    const due = await prisma.mailDraft.findMany({
        where: {
            state: { in: ["queued", "failed"] },
            permanent: false,
            sendAt: { not: null, lte: new Date() },
            attempts: { lt: MAX_SEND_ATTEMPTS },
            account: { state: { not: "auth" } }
        },
        select: { id: true, state: true },
        orderBy: { sendAt: "asc" },
        take: 50
    });
    let sent = 0;
    for (const draft of due) {
        if (draft.state === "failed") {
            await prisma.mailDraft.update({ where: { id: draft.id }, data: { state: "queued" } });
        }
        if (await deliverQueued(draft.id)) sent += 1;
    }
    return sent;
}

/** One message somebody started and has not sent. */
export interface MailDraftView {
    readonly id: string;
    readonly accountId: string;
    readonly identityId: string | null;
    readonly to: readonly core.MailAddress[];
    readonly cc: readonly core.MailAddress[];
    readonly bcc: readonly core.MailAddress[];
    readonly subject: string;
    readonly body: string;
    readonly inReplyToId: string | null;
    readonly forward: boolean;
    /** Set only while it is waiting to go, which is what the Outbox shows. */
    readonly sendAt: string | null;
    /** "draft" | "queued" | "sending" | "failed". Carried because the screen
     *  drew a failed message as one waiting to go out, at an hour in the past,
     *  with no way to open it, discard it or try it again - which is the one
     *  state a mail client must never be wrong about. */
    readonly state: string;
    /** Why it did not go, in words the writer reads, or "". */
    readonly failure: string;
    /** Whether anything will try it again on its own. False here means the only
     *  thing that will move it is the person reading the screen. */
    readonly willRetry: boolean;
    readonly updatedAt: string;
}

/**
 * Everything this person has started and not sent.
 *
 * Polaris' own drafts rather than the Drafts folder on the mail server. They are
 * not the same thing and conflating them is what left this screen permanently
 * empty: the composer saves here as somebody types, and the server's folder only
 * gets a copy when the composer closes (`fileDraftOnServer`) - which sync then
 * leaves out, so a draft is listed here once rather than twice.
 */
export async function listDrafts(userId: string): Promise<MailDraftView[]> {
    const rows = await prisma.mailDraft.findMany({
        // The sending check's own message is Polaris writing to itself. It is
        // reported on its own screen and has no business appearing in somebody's
        // drafts as a message they half wrote.
        // A delegate writing from one of these mailboxes keeps their drafts to
        // themselves: they are listed on the shared mailbox, never here.
        where: { account: { userId }, authorId: null, probe: false },
        orderBy: { updatedAt: "desc" },
        take: 200
    });
    return rows.map((row) => ({
        id: row.id,
        accountId: row.accountId,
        identityId: row.identityId,
        to: addressesFrom(row.toJson),
        cc: addressesFrom(row.ccJson),
        bcc: addressesFrom(row.bccJson),
        subject: row.subject,
        body: row.body,
        inReplyToId: row.inReplyToId,
        forward: row.forward,
        sendAt: row.sendAt?.toISOString() ?? null,
        state: row.state,
        failure: row.failure,
        willRetry: row.state === "failed" && !row.permanent && row.attempts < MAX_SEND_ATTEMPTS,
        updatedAt: row.updatedAt.toISOString()
    }));
}

/** Throw one away. Nothing was ever sent, so there is nothing to take back -
 *  except its copy in the server's Drafts folder, which goes with it. */
export async function discardDraft(
    userId: string,
    draftId: string,
    authorId: string | null = null
): Promise<void> {
    const draft = await prisma.mailDraft.findFirst({
        where: { id: draftId, account: { userId }, authorId },
        select: { id: true, account: { select: ACCOUNT_COLUMNS } }
    });
    if (!draft) return;
    await releaseDraftUploads([draft.id]);
    await prisma.mailDraft.delete({ where: { id: draft.id } });
    await removeDraftFromServer(draft.account, draft.id);
}
