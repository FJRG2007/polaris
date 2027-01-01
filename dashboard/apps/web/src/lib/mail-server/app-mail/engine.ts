/**
 * The engine's side of applications' mail: the mailbox it is handed over with, the
 * handing over, and reading what comes back.
 */

import { reached } from "../steps";
import * as core from "@polaris/core";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { applySettings } from "../engine-settings";
import type SMTPPool from "nodemailer/lib/smtp-pool";
import { createTransport, type Transporter } from "nodemailer";
import { prisma, type MailServer } from "@polaris/db";
import { call, download, mailSession, type StalwartCredentials } from "../stalwart";
import { connectToPort, endpointFor, MailServerUnreachable } from "../transport";
import { adminCredentials, MailServerAccessError, seal, unseal } from "../access";

const TLS_PORT = 465;
/** What comes back is read and removed, so this only fills if reading stops. */
const QUOTA_BYTES = 256 * 1024 * 1024;
const IDLE_MS = 60_000;
/** Read per pass, and the most of one message looked at. */
const RETURNS = 50;
const MAX_RETURN_BYTES = 2 * 1024 * 1024;

const mailboxOf = (server: MailServer) => `${core.MAIL_APPS_NAME}@${server.primaryDomain}`;

function credentialsOf(server: MailServer): StalwartCredentials | null {
    const password = unseal(server.appSecret, server.appSecretNonce, server.appSecretKeyId);
    return password ? { username: mailboxOf(server), password } : null;
}

/**
 * Make a mail server ready for applications: its mailbox, leave for that mailbox alone
 * to send as other addresses, and word of what becomes of each message. Safe to run
 * again, which also puts right a password the engine lost.
 */
export async function prepareEngine(server: MailServer): Promise<MailServer> {
    if (!server.applicationId || !reached(server.step, "admin"))
        throw new MailServerAccessError("This mail server is still being set up.");
    const endpoint = await endpointFor(server.applicationId);
    const admin = adminCredentials(server);
    const ask = (calls: readonly core.JmapCall[]) => call(endpoint, admin, calls);

    const domains = core.listOfAnswer<{ id: string; name: string }>(await ask(core.domainListCalls()), "domains");
    const domainId = domains.find((domain) => domain.name === server.primaryDomain)?.id;
    if (!domainId)
        throw new MailServerAccessError(
            `${server.primaryDomain} is missing from the mail server. Repair it from the start.`
        );
    const accounts = core.listOfAnswer<{ id: string; name: string; domainId: string }>(
        await ask(core.accountListCalls()),
        "accounts"
    );
    const existing = accounts.find(
        (account) => account.name === core.MAIL_APPS_NAME && account.domainId === domainId
    );
    const password = randomBytes(24).toString("base64url");
    if (existing) {
        core.assertApplied(await ask([core.accountPasswordCall(existing.id, password)]), "password", existing.id);
    } else {
        core.createdId(
            await ask([
                core.accountCreateCall({
                    name: core.MAIL_APPS_NAME,
                    domainId,
                    password,
                    quotaBytes: QUOTA_BYTES,
                    // i18n-ignore stored on the engine; no screen shows it
                    description: "Polaris sends applications' mail with this mailbox and reads what comes back."
                })
            ]),
            "account",
            "account"
        );
    }

    const [rule] = core.listOfAnswer<{ mustMatchSender?: { match?: unknown; else?: unknown } }>(
        await ask([core.senderRuleGetCall()]),
        "rule"
    );
    core.assertApplied(
        await ask([core.senderRuleCall(mailboxOf(server), rule?.mustMatchSender ?? {})]),
        "rule",
        "singleton"
    );

    const hooks = core.listOfAnswer<{ id: string; url?: string }>(await ask(core.webhookListCalls()), "hooks");
    const hook = hooks.find((one) => one.url?.endsWith(`/api/mail-server/${server.id}/events`));
    if (hook) core.assertApplied(await ask([core.webhookEventsCall(hook.id)]), "webhook", hook.id);
    await applySettings(endpoint, admin);

    const sealed = seal(password);
    forgetPool(server.id);
    return prisma.mailServer.update({
        where: { id: server.id },
        data: { appSecret: sealed.ciphertext, appSecretNonce: sealed.nonce, appSecretKeyId: sealed.keyId }
    });
}

// ---------------------------------------------------------------------------
// Handing a message over
// ---------------------------------------------------------------------------

interface Pool {
    readonly transport: Transporter<SMTPPool.SentMessageInfo>;
    readonly made: string;
    idle: NodeJS.Timeout | null;
}

const pools = new Map<string, Pool>();

function forgetPool(serverId: string): void {
    const pool = pools.get(serverId);
    if (!pool) return;
    if (pool.idle) clearTimeout(pool.idle);
    pools.delete(serverId);
    pool.transport.close();
}

function poolFor(server: MailServer, credentials: StalwartCredentials): Pool {
    const made = `${server.applicationId}:${Buffer.from(server.appSecretNonce ?? []).toString("hex")}`;
    const held = pools.get(server.id);
    if (held?.made === made) return held;
    forgetPool(server.id);
    const transport = createTransport({
        pool: true,
        maxConnections: 5,
        maxMessages: 200,
        maxRequeues: 1,
        host: server.hostname,
        port: TLS_PORT,
        secure: true,
        auth: { user: credentials.username, pass: credentials.password },
        // The connection is made inside the machine the engine runs on (see
        // `connectToPort`), where its certificate may not be issued yet.
        tls: { rejectUnauthorized: false, servername: server.hostname },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 60_000,
        getSocket(_options: unknown, done: (error: Error | null, socket?: { connection: Duplex }) => void) {
            void (async () => {
                if (!server.applicationId) throw new MailServerUnreachable("The mail server's service is missing.");
                const { stream, release } = await connectToPort(await endpointFor(server.applicationId), TLS_PORT);
                stream.once("close", release);
                return stream;
            })().then(
                (connection) => done(null, { connection }),
                (error: Error) => done(error)
            );
        }
    } as SMTPPool.Options);
    // A connection the engine closed is opened again by the next message.
    transport.on("error", () => undefined);
    const pool: Pool = { transport, made, idle: null };
    pools.set(server.id, pool);
    return pool;
}

export type HandOver =
    /** The engine has it. Recipients it would not take are named with what it said. */
    | { readonly taken: true; readonly rejected: ReadonlyMap<string, string> }
    /** `again`: nothing was wrong with the message, so it is worth another try. */
    | { readonly taken: false; readonly again: boolean; readonly said: string };

interface SmtpFailure {
    readonly responseCode?: number;
    readonly response?: string;
    readonly message?: string;
    readonly rejectedErrors?: readonly { recipient?: string; response?: string }[];
}

const refusals = (failure: { rejectedErrors?: SmtpFailure["rejectedErrors"] }) =>
    new Map(
        (failure.rejectedErrors ?? []).flatMap((one) =>
            one.recipient ? [[one.recipient.toLowerCase(), one.response ?? ""] as const] : []
        )
    );

export async function handOver(
    server: MailServer,
    mail: SMTPPool.MailOptions & { envelope: { from: string; to: string[] } }
): Promise<HandOver> {
    const credentials = credentialsOf(server);
    if (!credentials) return { taken: false, again: true, said: "The mail server is not ready for applications yet." };
    const pool = poolFor(server, credentials);
    if (pool.idle) clearTimeout(pool.idle);
    try {
        const sent = await pool.transport.sendMail(mail);
        return { taken: true, rejected: refusals(sent as unknown as SmtpFailure) };
    } catch (caught) {
        const failure = caught as SmtpFailure;
        const rejected = refusals(failure);
        // Every recipient was turned away: the message was fine and there is nobody left.
        if (rejected.size > 0 && rejected.size === mail.envelope.to.length) return { taken: true, rejected };
        const code = failure.responseCode ?? 0;
        // 535 is the password, which preparing the engine again puts right.
        const again = code < 500 || code === 535;
        const said = failure.response ?? (code ? (failure.message ?? "") : "The mail server is not answering.");
        if (code === 535) await prepareEngine(server).catch(() => undefined);
        if (!code) console.error("polaris: could not hand a message to a mail server:", failure.message);
        return { taken: false, again, said: said.slice(0, 500) };
    } finally {
        pool.idle = setTimeout(() => forgetPool(server.id), IDLE_MS);
        pool.idle.unref();
    }
}

// ---------------------------------------------------------------------------
// What comes back
// ---------------------------------------------------------------------------

/** Hand each message that came back to `take`, oldest first, and remove it. */
export async function readReturns(server: MailServer, take: (raw: string) => Promise<void>): Promise<number> {
    const credentials = credentialsOf(server);
    if (!credentials || !server.applicationId) return 0;
    const endpoint = await endpointFor(server.applicationId);
    const session = await mailSession(endpoint, credentials);
    const ask = (calls: readonly core.JmapCall[]) => call(endpoint, credentials, calls, core.jmapMailRequest);
    const messages = core.listOfAnswer<{ id: string; blobId?: string; size?: number }>(
        await ask(core.oldestMessagesCalls(session.accountId, RETURNS)),
        "messages"
    );
    for (const message of messages) {
        if (!message.blobId || (message.size ?? 0) > MAX_RETURN_BYTES) continue;
        const path = core.downloadPath(session.downloadUrl, {
            accountId: session.accountId,
            blobId: message.blobId,
            type: "message/rfc822",
            name: "returned.eml"
        });
        await take((await download(endpoint, credentials, path)).toString("latin1"));
    }
    if (messages.length > 0)
        core.answerOf(
            await ask([core.destroyMessagesCall(session.accountId, messages.map((message) => message.id))]),
            "destroy"
        );
    return messages.length;
}
