/**
 * Taking an email from an application and sending it.
 *
 * It goes to the engine while the application waits, so the answer says it left. When
 * the engine cannot be reached the message is kept, sealed, and tried again: the
 * application is told it is waiting and never has to send it twice.
 */

import { listDomains } from "../operations";
import { requireServer } from "../access";
import * as compose from "./compose";
import * as records from "./records";
import { handOver } from "./engine";
import { returnAddress } from "./outcome";
import { createHash, randomUUID } from "node:crypto";
import { appBaseUrl } from "@/lib/domain-service";
import { memberOrgIds } from "@/lib/orgs/org-service";
import { clickPath, openPath, shortId } from "./keys";
import { rateLimit } from "@/lib/rate-limit-service";
import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { Prisma, prisma, type MailAppSender, type MailServer } from "@polaris/db";

/** A request that is not going to be sent, said to whoever wrote the application. */
export class MailAppRefusal extends Error {
    public constructor(
        public readonly status: number,
        message: string
    ) {
        super(message);
        this.name = "MailAppRefusal";
    }
}

/** Who is sending: a deployed project's services, or somebody's API key. */
export type Caller =
    | { readonly kind: "project"; readonly sender: MailAppSender; readonly server: MailServer }
    | { readonly kind: "account"; readonly userId: string; readonly isAdmin: boolean };

export const callerId = (caller: Caller) =>
    caller.kind === "project" ? `sender:${caller.sender.id}` : `user:${caller.userId}`;

/** Asked for by one caller in a minute: far above an application's own mail, and what
 *  stops one gone wrong from filling the engine's queue. */
const PER_MINUTE = 1000;
/** How long a message waits for the engine before it is given up on. */
const GIVE_UP_MS = 24 * 60 * 60_000;
/** A message nobody finished handing over: Polaris stopped in the middle of it. */
export const ABANDONED_MS = 2 * 60_000;

const domainsHeld = new Map<string, { at: number; names: Promise<string[]> }>();

function domainsOf(server: MailServer): Promise<string[]> {
    const held = domainsHeld.get(server.id);
    if (held && Date.now() - held.at < 60_000) return held.names;
    const names = listDomains(server).then((domains) => domains.map((domain) => domain.name.toLowerCase()));
    domainsHeld.set(server.id, { at: Date.now(), names });
    names.catch(() => domainsHeld.delete(server.id));
    return names;
}

/** The mail servers an account may send through. */
export async function serversOf(caller: Extract<Caller, { kind: "account" }>): Promise<MailServer[]> {
    const rows = await prisma.mailServer.findMany({
        where: {
            status: { in: ["ready", "down"] },
            OR: [{ ownerId: caller.userId, orgId: null }, { orgId: { in: await memberOrgIds(caller.userId) } }]
        },
        orderBy: { createdAt: "asc" }
    });
    const allowed = await Promise.all(
        rows.map((row) => requireServer({ id: caller.userId, isAdmin: caller.isAdmin }, row.id).catch(() => null))
    );
    return allowed.filter((row): row is MailServer => row !== null);
}

async function originOf(
    caller: Caller,
    from: compose.NamedAddress | undefined
): Promise<{ server: MailServer; from: compose.NamedAddress }> {
    const domain = from?.address.split("@")[1] ?? "";
    if (caller.kind === "project") {
        const own = caller.sender.domain;
        if (from && domain !== own)
            throw new MailAppRefusal(403, `This project sends as ${own}. Use an address there.`);
        return { server: caller.server, from: from ?? { address: `no-reply@${own}`, name: "" } };
    }
    if (!from) throw new MailAppRefusal(400, "from: say which address it comes from.");
    for (const server of await serversOf(caller)) {
        const names = await domainsOf(server).catch(() => [server.primaryDomain]);
        if (names.includes(domain)) return { server, from };
    }
    throw new MailAppRefusal(403, `None of your mail servers sends as ${domain}.`);
}

/** What is needed to send a message again later. */
interface Kept {
    readonly mail: compose.OutgoingEmail;
    readonly from: compose.NamedAddress;
    readonly trackOpens: boolean;
    readonly trackClicks: boolean;
}

export interface SendAnswer {
    readonly id: string;
    readonly status: records.MessageStatus;
    /** Addresses it was not sent to, because they bounced or complained before. */
    readonly skipped: string[];
}

async function answerFor(id: string): Promise<SendAnswer> {
    const message = await records.readMessage({ id });
    if (!message) throw new MailAppRefusal(404, "That message is no longer kept.");
    return {
        id,
        status: message.status,
        skipped: message.recipients.filter((one) => one.status === "skipped").map((one) => one.address)
    };
}

/** Send an email an application asked for. The same `requestKey` twice is one email. */
export async function sendFromApp(
    caller: Caller,
    mail: compose.OutgoingEmail,
    requestKey: string | null
): Promise<SendAnswer> {
    const { server, from } = await originOf(caller, mail.from);
    if (!server.appSecret)
        throw new MailAppRefusal(409, "This mail server is not open to applications yet. Allow it under Mail server > Applications.");
    const allowed = await rateLimit(`mail-app:${callerId(caller)}`, PER_MINUTE, 60_000);
    if (!allowed.ok) throw new MailAppRefusal(429, `At most ${PER_MINUTE} emails a minute.`);

    const recipients = compose.recipientsOf(mail);
    const suppressed = await records.suppressedAmong(server.id, recipients.map((one) => one.address));
    const sender = caller.kind === "project" ? caller.sender : null;
    const unique = createHash("sha256").update(`${callerId(caller)}\n${requestKey ?? randomUUID()}`).digest("base64url");
    let id: string;
    try {
        ({ id } = await prisma.mailAppMessage.create({
            data: {
                serverId: server.id,
                senderId: sender?.id ?? null,
                requestKey: unique,
                fromAddress: from.address,
                fromName: from.name,
                subject: mail.subject,
                recipients: {
                    create: recipients.map((one) => ({
                        ...one,
                        status: suppressed.has(one.address) ? "skipped" : "sending"
                    }))
                }
            },
            select: { id: true }
        }));
    } catch (caught) {
        if (!(caught instanceof Prisma.PrismaClientKnownRequestError) || caught.code !== "P2002") throw caught;
        const existing = await prisma.mailAppMessage.findUniqueOrThrow({
            where: { requestKey: unique },
            select: { id: true }
        });
        // Asked for again because the first time never answered: only then is it sent now,
        // by whichever of the callers gets here first.
        const { count } = await prisma.mailAppMessage.updateMany({
            where: {
                id: existing.id,
                status: "sending",
                payload: null,
                updatedAt: { lt: new Date(Date.now() - ABANDONED_MS) }
            },
            data: { updatedAt: new Date() }
        });
        if (!count) return answerFor(existing.id);
        id = existing.id;
    }
    if (sender)
        void prisma.mailAppSender
            .updateMany({ where: { id: sender.id }, data: { lastSentAt: new Date() } })
            .catch(() => undefined);
    await deliver(server, id, {
        mail,
        from,
        trackOpens: sender?.trackOpens ?? false,
        trackClicks: sender?.trackClicks ?? false
    });
    return answerFor(id);
}

/** Hand a message over and write down what came of it. */
async function deliver(server: MailServer, id: string, kept: Kept): Promise<boolean> {
    const { mail, from } = kept;
    const waiting = await prisma.mailAppRecipient.findMany({
        where: { messageId: id, status: "sending" },
        select: { address: true }
    });
    if (waiting.length === 0) {
        await prisma.mailAppMessage.update({
            where: { id },
            data: { status: "failed", error: "Every address it was for bounced or complained before.", ...EMPTY }
        });
        return true;
    }
    const going = new Set(waiting.map((one) => one.address));
    const shown = (all: readonly compose.NamedAddress[]) => all.map(({ name, address }) => ({ name, address }));
    const domain = from.address.split("@")[1]!;
    const result = await handOver(server, {
        // Everybody it was written to is still named, as in any message; only those the
        // envelope carries receive it.
        from: { ...from },
        to: shown(mail.to),
        cc: shown(mail.cc),
        ...(mail.replyTo ? { replyTo: { ...mail.replyTo } } : {}),
        subject: mail.subject,
        text: mail.text?.trim() || compose.textOf(mail.html ?? ""),
        ...(mail.html ? { html: await tracked(mail.html, id, kept) } : {}),
        headers: mail.headers,
        messageId: `<${shortId(id)}@${domain}>`,
        attachments: mail.attachments.map((one) => ({
            filename: one.filename,
            content: Buffer.from(one.content, "base64"),
            ...(one.contentType ? { contentType: one.contentType } : {}),
            ...(one.contentId ? { cid: one.contentId } : {})
        })),
        // Nothing an application sends may name a file or an address to read from here.
        disableFileAccess: true,
        disableUrlAccess: true,
        envelope: { from: returnAddress(shortId(id), server.primaryDomain), to: [...going] }
    });
    if (result.taken) {
        await prisma.mailAppMessage.update({ where: { id }, data: { status: "sending", error: null, ...EMPTY } });
        await records.settle(server.id, id, [
            ...[...result.rejected].map(([address, detail]) => ({ address, status: "bounced" as const, detail })),
            { address: null, status: "sent" }
        ]);
        return true;
    }
    if (!result.again) {
        await prisma.mailAppMessage.update({ where: { id }, data: { status: "failed", error: result.said, ...EMPTY } });
        return true;
    }
    const row = await prisma.mailAppMessage.findUniqueOrThrow({ where: { id }, select: { createdAt: true, attempts: true, payload: true } });
    if (Date.now() - row.createdAt.getTime() > GIVE_UP_MS) {
        await prisma.mailAppMessage.update({ where: { id }, data: { status: "failed", error: result.said, ...EMPTY } });
        return true;
    }
    const sealed = row.payload ? null : encryptSecret(JSON.stringify(kept), loadEnv().POLARIS_MASTER_KEY);
    await prisma.mailAppMessage.update({
        where: { id },
        data: {
            status: "waiting",
            error: result.said,
            attempts: { increment: 1 },
            nextAttemptAt: new Date(Date.now() + Math.min(30, 2 ** row.attempts) * 60_000),
            ...(sealed
                ? { payload: sealed.ciphertext, payloadNonce: sealed.nonce, payloadKeyId: sealed.keyId }
                : {})
        }
    });
    return false;
}

const EMPTY = { payload: null, payloadNonce: null, payloadKeyId: null, nextAttemptAt: null } as const;

async function tracked(html: string, id: string, kept: Kept): Promise<string> {
    if (!kept.trackOpens && !kept.trackClicks) return html;
    const base = (await appBaseUrl()).replace(/\/$/, "");
    const linked = kept.trackClicks ? compose.rewriteLinks(html, (url) => base + clickPath(id, url)) : html;
    return kept.trackOpens ? compose.withOpenMark(linked, base + openPath(id)) : linked;
}

const BATCH = 100;
/** Longer than handing one over can take, so two passes never send the same message. */
const CLAIM_MS = 5 * 60_000;

/** Try again what is waiting for its mail server. */
export async function sendWaiting(): Promise<{ sent: number }> {
    const due = await prisma.mailAppMessage.findMany({
        where: { nextAttemptAt: { lte: new Date() } },
        orderBy: { nextAttemptAt: "asc" },
        take: BATCH,
        select: { id: true, serverId: true, nextAttemptAt: true }
    });
    const silent = new Set<string>();
    let sent = 0;
    for (const { id, serverId, nextAttemptAt } of due) {
        // One that does not answer is not asked again for each of its messages.
        if (silent.has(serverId)) continue;
        const { count } = await prisma.mailAppMessage.updateMany({
            where: { id, nextAttemptAt },
            data: { nextAttemptAt: new Date(Date.now() + CLAIM_MS) }
        });
        if (!count) continue;
        const row = await prisma.mailAppMessage.findUnique({ where: { id }, include: { server: true } });
        if (!row?.payload || !row.payloadNonce) continue;
        const kept = JSON.parse(
            decryptSecret(
                {
                    ciphertext: Buffer.from(row.payload),
                    nonce: Buffer.from(row.payloadNonce),
                    keyId: row.payloadKeyId ?? ""
                },
                loadEnv().POLARIS_MASTER_KEY
            )
        ) as Kept;
        if (await deliver(row.server, id, kept)) sent += 1;
        else silent.add(serverId);
    }
    return { sent };
}
