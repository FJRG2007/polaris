/**
 * Mail that arrives for an application: the addresses that are a project's, the
 * mailbox on the engine that holds what they receive, and telling the project.
 *
 * Each project has a mailbox of its own, so one message written to two projects
 * reaches both. What a message says stays there and is read when it is asked for;
 * Polaris keeps the list.
 */

import * as core from "@polaris/core";
import { MailAppRefusal } from "./send";
import { receivedView, type ReceivedView } from "./received-view";
import { randomBytes } from "node:crypto";
import { simpleParser } from "mailparser";
import { endpointFor } from "../transport";
import { isUuid } from "@/lib/uuid";
import { longId, shortId, webhookSecret } from "./keys";
import { listDomains, reservedAt } from "../operations";
import * as hooks from "@/lib/notifications/outbound-hooks";
import { adminCredentials, MailServerAccessError, seal, unseal } from "../access";
import { call, download, mailSession, type StalwartCredentials } from "../stalwart";
import { prisma, type MailAppSender, type MailServer } from "@polaris/db";

/** What a full mailbox does is refuse mail, so there is room for a month of it. */
const QUOTA_BYTES = 5 * 1024 ** 3;
export const RECEIVED_KEEP_DAYS = 30;
const BATCH = 50;
const PASSES = 20;

const nameOf = (senderId: string) => `${core.MAIL_INBOX_PREFIX}${shortId(senderId)}`;
const subjectOf = (senderId: string) => `mail.app:${senderId}`;

type Inbox = Pick<MailAppSender, "id" | "receives" | "inboxSecret" | "inboxSecretNonce" | "inboxSecretKeyId">;

function credentialsOf(server: MailServer, sender: Inbox): StalwartCredentials | null {
    const password = unseal(sender.inboxSecret, sender.inboxSecretNonce, sender.inboxSecretKeyId);
    return password ? { username: `${nameOf(sender.id)}@${server.primaryDomain}`, password } : null;
}

async function administration(server: MailServer) {
    if (!server.applicationId) throw new MailServerAccessError("This mail server is still being set up.");
    const endpoint = await endpointFor(server.applicationId);
    const admin = adminCredentials(server);
    return (calls: readonly core.JmapCall[]) => call(endpoint, admin, calls);
}

type Ask = Awaited<ReturnType<typeof administration>>;

const accountsOf = async (ask: Ask) =>
    core.listOfAnswer<{ id: string; name: string }>(await ask(core.accountListCalls()), "accounts");

// ---------------------------------------------------------------------------
// Which addresses, and who is told
// ---------------------------------------------------------------------------

/** Make a project's addresses these, on the engine and here. None closes its mailbox. */
export async function setReceiving(server: MailServer, sender: Inbox, addresses: readonly string[]): Promise<void> {
    const wanted = [...new Set(addresses)];
    if (wanted.length === 0) return closeInbox(server, sender);
    const domains = await listDomains(server);
    const aliases = wanted.map((address) => {
        const at = address.lastIndexOf("@");
        const name = address.slice(0, at);
        const domain = domains.find((one) => one.name === address.slice(at + 1));
        if (!domain) throw new MailServerAccessError(`${address} is not at a domain of this mail server.`);
        if (reservedAt(domain, name)) throw new MailServerAccessError(`${address} is Polaris's own. Choose another name.`);
        return { name, domainId: domain.id, address };
    });
    const home = domains.find((domain) => domain.name === server.primaryDomain);
    if (!home)
        throw new MailServerAccessError(`${server.primaryDomain} is missing from the mail server. Repair it from the start.`);

    const ask = await administration(server);
    let accountId = (await accountsOf(ask)).find((account) => account.name === nameOf(sender.id))?.id;
    if (!accountId || !sender.inboxSecret) {
        const password = randomBytes(24).toString("base64url");
        if (accountId)
            core.assertApplied(await ask([core.accountPasswordCall(accountId, password)]), "password", accountId);
        else
            accountId = core.createdId(
                await ask([
                    core.accountCreateCall({
                        name: nameOf(sender.id),
                        domainId: home.id,
                        password,
                        quotaBytes: QUOTA_BYTES,
                        // i18n-ignore stored on the engine; no screen shows it
                        description: "Polaris keeps the mail that arrives for an application here."
                    })
                ]),
                "account",
                "account"
            );
        const sealed = seal(password);
        await prisma.mailAppSender.update({
            where: { id: sender.id },
            data: { inboxSecret: sealed.ciphertext, inboxSecretNonce: sealed.nonce, inboxSecretKeyId: sealed.keyId }
        });
    }
    try {
        core.assertApplied(await ask([core.accountAliasesCall(accountId, aliases)]), "aliases", accountId);
    } catch (caught) {
        if (caught instanceof core.StalwartRefusal && caught.type === "primaryKeyViolation")
            throw new MailServerAccessError(
                wanted.length === 1
                    ? `${wanted[0]} already belongs to a mailbox, a forward or another project.`
                    : "One of those addresses already belongs to a mailbox, a forward or another project."
            );
        throw caught;
    }
    await prisma.mailAppSender.update({ where: { id: sender.id }, data: { receives: wanted } });
}

/** Stop taking mail for a project. Its mailbox goes, with what is in it. */
export async function closeInbox(server: MailServer, sender: Inbox): Promise<void> {
    await hooks.dropSubjectHooks(subjectOf(sender.id));
    if (sender.receives.length === 0 && !sender.inboxSecret) return;
    const ask = await administration(server);
    const accountId = (await accountsOf(ask)).find((account) => account.name === nameOf(sender.id))?.id;
    if (accountId) core.assertApplied(await ask([core.accountDestroyCall(accountId)]), "destroy", accountId);
    await prisma.$transaction([
        prisma.mailAppReceived.deleteMany({ where: { senderId: sender.id } }),
        prisma.mailAppSender.updateMany({
            where: { id: sender.id },
            data: { receives: [], inboxSecret: null, inboxSecretNonce: null, inboxSecretKeyId: null }
        })
    ]);
}

/** Whether a new address may be posted to is checked before the old one goes. */
export async function setWebhook(actorId: string, senderId: string, url: string): Promise<void> {
    const subject = subjectOf(senderId);
    const existing = await hooks.listSubjectHooks(subject);
    if (!url) return hooks.dropSubjectHooks(subject);
    if (existing[0] && (await hooks.subjectHookUrl(subject)) === url) {
        // Saving it again is how somebody switches back on one Polaris gave up on.
        if (!existing[0].enabled) await hooks.setSubjectHookEnabled(subject, existing[0].id, true);
        return;
    }
    const made = await hooks.createSubjectHook(subject, actorId, {
        name: "Incoming email",
        url,
        secret: webhookSecret(senderId)
    });
    if ("error" in made)
        throw new MailServerAccessError(
            made.error === "rateLimited"
                ? "Too many changes in a row. Try again in a few minutes."
                : "Polaris cannot post to that address. It must be public and answer over http or https."
        );
    for (const old of existing) await hooks.deleteSubjectHook(subject, old.id);
}

export interface WebhookState {
    readonly url: string;
    /** Polaris stopped posting to it after it failed again and again. */
    readonly switchedOff: boolean;
    readonly lastFailed: boolean;
}

export async function webhookOf(senderId: string): Promise<WebhookState | null> {
    const subject = subjectOf(senderId);
    const [state] = [...(await hooks.subjectHookStates(subject)).values()];
    if (!state) return null;
    return {
        url: (await hooks.subjectHookUrl(subject)) ?? "",
        switchedOff: state.switchedOff,
        lastFailed: state.last !== null && state.last.status !== "sent" && state.last.error !== null
    };
}

// ---------------------------------------------------------------------------
// What arrived
// ---------------------------------------------------------------------------

const reading = new Map<string, Promise<void>>();

/** Write down what a project's mailbox received since last time and tell the project. */
export async function collectInbox(server: MailServer, sender: Inbox): Promise<void> {
    // One that arrives while another is being read is seen by the pass after it.
    const after = (reading.get(sender.id) ?? Promise.resolve()).catch(() => undefined).then(() => collect(server, sender));
    reading.set(sender.id, after);
    try {
        await after;
    } finally {
        if (reading.get(sender.id) === after) reading.delete(sender.id);
    }
}

async function collect(server: MailServer, sender: Inbox): Promise<void> {
    const credentials = credentialsOf(server, sender);
    if (!credentials || !server.applicationId) return;
    const endpoint = await endpointFor(server.applicationId);
    const { accountId } = await mailSession(endpoint, credentials);
    const ask = (calls: readonly core.JmapCall[]) => call(endpoint, credentials, calls, core.jmapMailRequest);
    for (let pass = 0; pass < PASSES; pass += 1) {
        const messages = core.arrivedMessages(await ask(core.unhandledMessagesCalls(accountId, BATCH)));
        if (messages.length === 0) return;
        for (const message of messages) await record(server, sender, message);
        core.answerOf(await ask([core.markHandledCall(accountId, messages.map((message) => message.id))]), "handled");
        if (messages.length < BATCH) return;
    }
}

/** Safe to repeat: the same message is one row and one notice. */
async function record(server: MailServer, sender: Inbox, message: core.ArrivedMessage): Promise<void> {
    const from = message.from?.[0];
    const row = await prisma.mailAppReceived.upsert({
        where: { senderId_engineId: { senderId: sender.id, engineId: message.id } },
        update: {},
        create: {
            serverId: server.id,
            senderId: sender.id,
            engineId: message.id,
            toAddress: (message.deliveredTo ?? sender.receives[0] ?? "").slice(0, 320),
            fromAddress: (from?.email ?? "").toLowerCase().slice(0, 320),
            fromName: (from?.name ?? "").slice(0, 200),
            subject: (message.subject ?? "").slice(0, 998),
            size: message.size ?? 0,
            attachments: message.hasAttachment ?? false,
            spam: message.spam,
            receivedAt: message.receivedAt ? new Date(message.receivedAt) : new Date()
        }
    });
    await hooks.queueSubjectEvent(subjectOf(sender.id), "email.received", `mail:${row.id}`, { ...receivedView(row) });
}

/** The engine said something arrived at these addresses. Not waited for by it. */
export async function heardArrivals(server: MailServer, addresses: readonly string[]): Promise<void> {
    if (addresses.length === 0) return;
    // `sales+anything@` is delivered to `sales@`.
    const plain = [...new Set(addresses.map((address) => address.toLowerCase().replace(/\+[^@]*@/, "@")))];
    const senders = await prisma.mailAppSender.findMany({
        where: { serverId: server.id, receives: { hasSome: plain } }
    });
    for (const sender of senders)
        await collectInbox(server, sender).catch((caught: unknown) =>
            console.error("polaris: could not read an application's incoming mail:", caught)
        );
}

/**
 * What no event brought: mail that came while Polaris was away, messages past their
 * time, and mailboxes whose project is gone.
 */
export async function tidyInboxes(server: MailServer, now: Date = new Date()): Promise<void> {
    const senders = await prisma.mailAppSender.findMany({ where: { serverId: server.id } });
    for (const sender of senders) {
        if (sender.receives.length === 0) continue;
        await collectInbox(server, sender);
        await forgetOld(server, sender, now);
    }
    const ask = await administration(server);
    const kept = new Set(senders.map((sender) => nameOf(sender.id)));
    for (const account of await accountsOf(ask)) {
        if (!account.name.startsWith(core.MAIL_INBOX_PREFIX) || kept.has(account.name)) continue;
        const id = longId(account.name.slice(core.MAIL_INBOX_PREFIX.length));
        // Allowed between the two reads above.
        if (isUuid(id) && (await prisma.mailAppSender.findUnique({ where: { id }, select: { id: true } }))) continue;
        core.assertApplied(await ask([core.accountDestroyCall(account.id)]), "destroy", account.id);
    }
}

/** The webhooks of projects that were deleted, or whose mail server was. */
export async function forgetWebhooks(): Promise<void> {
    const rows = await prisma.outboundWebhook.findMany({
        where: { subject: { startsWith: subjectOf("") } },
        select: { subject: true }
    });
    const ids = rows.map((row) => row.subject!.slice(subjectOf("").length)).filter(isUuid);
    if (ids.length === 0) return;
    const kept = await prisma.mailAppSender.findMany({ where: { id: { in: ids } }, select: { id: true } });
    const held = new Set(kept.map((sender) => sender.id));
    for (const id of ids) if (!held.has(id)) await hooks.dropSubjectHooks(subjectOf(id));
}

async function forgetOld(server: MailServer, sender: Inbox, now: Date): Promise<void> {
    const credentials = credentialsOf(server, sender);
    if (!credentials || !server.applicationId) return;
    const before = new Date(now.getTime() - RECEIVED_KEEP_DAYS * 86_400_000);
    for (;;) {
        const old = await prisma.mailAppReceived.findMany({
            where: { senderId: sender.id, createdAt: { lt: before } },
            select: { id: true, engineId: true },
            orderBy: { id: "asc" },
            take: 200
        });
        if (old.length === 0) return;
        const endpoint = await endpointFor(server.applicationId);
        const { accountId } = await mailSession(endpoint, credentials);
        core.answerOf(
            await call(
                endpoint,
                credentials,
                [core.destroyMessagesCall(accountId, old.map((row) => row.engineId))],
                core.jmapMailRequest
            ),
            "destroy"
        );
        await prisma.mailAppReceived.deleteMany({ where: { id: { in: old.map((row) => row.id) } } });
    }
}

// ---------------------------------------------------------------------------
// Reading it
// ---------------------------------------------------------------------------

export interface ReceivedMessage extends Omit<ReceivedView, "attachments"> {
    readonly to: readonly { address: string; name: string }[];
    readonly cc: readonly { address: string; name: string }[];
    readonly replyTo: readonly { address: string; name: string }[];
    readonly messageId: string | null;
    readonly inReplyTo: string | null;
    readonly text: string;
    /** As its writer sent it: whoever shows it on a page cleans it first. */
    readonly html: string | null;
    readonly attachments: readonly {
        filename: string;
        contentType: string;
        contentId: string | null;
        size: number;
        /** base64 */
        content: string;
    }[];
}

/** One message in full, read from its mailbox. */
export async function readReceived(where: {
    id: string;
    senderId?: string;
    serverId?: string | { in: string[] };
}): Promise<ReceivedMessage | null> {
    const row = await prisma.mailAppReceived.findFirst({ where, include: { sender: true, server: true } });
    if (!row) return null;
    const { sender, server } = row;
    const credentials = credentialsOf(server, sender);
    if (!credentials || !server.applicationId) return null;
    const endpoint = await endpointFor(server.applicationId);
    const session = await mailSession(endpoint, credentials);
    const [found] = core.listOfAnswer<{ blobId?: string }>(
        await call(endpoint, credentials, [core.messageBlobCall(session.accountId, row.engineId)], core.jmapMailRequest),
        "messages"
    );
    if (!found?.blobId) throw new MailAppRefusal(410, "That email is no longer in the mail server.");
    const raw = await download(
        endpoint,
        credentials,
        core.downloadPath(session.downloadUrl, {
            accountId: session.accountId,
            blobId: found.blobId,
            type: "message/rfc822",
            name: "received.eml"
        })
    );
    return { ...receivedView(row), ...(await parsed(raw)) };
}

type Addressed = Awaited<ReturnType<typeof simpleParser>>["to"];

const people = (field: Addressed) =>
    (Array.isArray(field) ? field : field ? [field] : [])
        .flatMap((one) => one.value)
        .flatMap((one) => (one.group ? one.group : [one]))
        .flatMap((one) => (one.address ? [{ address: one.address, name: one.name }] : []));

export async function parsed(
    raw: Buffer
): Promise<Omit<ReceivedMessage, Exclude<keyof ReceivedView, "attachments">>> {
    // Links and images stay as they came: nothing is fetched or rewritten here.
    const mail = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
    return {
        to: people(mail.to),
        cc: people(mail.cc),
        replyTo: people(mail.replyTo),
        messageId: mail.messageId ?? null,
        inReplyTo: mail.inReplyTo ?? null,
        text: mail.text ?? "",
        html: typeof mail.html === "string" ? mail.html : null,
        attachments: mail.attachments.map((file) => ({
            filename: file.filename ?? "attachment",
            contentType: file.contentType,
            contentId: file.cid ?? null,
            size: file.size,
            content: file.content.toString("base64")
        }))
    };
}
