/**
 * Putting a message on the wire, and putting the same bytes in Sent.
 *
 * The message is built once, as MIME, and those exact bytes are what is handed
 * to SMTP and what is appended to the Sent folder. Building it twice - once for
 * sending and once for the copy - is how a client ends up with a Sent folder
 * that does not match what the other person received, which is the kind of thing
 * nobody notices until it matters.
 *
 * What is deliberately not done here is as important as what is:
 *
 * - **No tracking pixel, ever.** This app blocks other people's; writing one
 *   would be indefensible.
 * - **No read receipt unless somebody explicitly asked for one** on that
 *   message, and the request is a header the other client is free to ignore -
 *   which is what Polaris does with them in the other direction.
 * - **Nothing is added to the body.** No footer, no "sent from", no link back
 *   here. What was written is what is sent.
 */

import { marked } from "marked";
import * as core from "@polaris/core";
import { createTransport } from "nodemailer";
import type Mail from "nodemailer/lib/mailer";
import { MailAuthError } from "./credentials";
import { sanitizeSignatureHtml, spliceSignatureHtml } from "./signature-html";
import { asMailFailure, isLoopback } from "./imap";
import MailComposer from "nodemailer/lib/mail-composer";
import { withMailCredential, type MailCredential, type MailCredentialSource } from "./credentials";

/** What an account has to carry to send. */
export interface MailSendSource extends MailCredentialSource {
    readonly smtpHost: string;
    readonly smtpPort: number;
    readonly smtpSecurity: string;
}

/**
 * The outgoing server would not take this message.
 *
 * Its own class because it is the one send failure that is about the message
 * rather than about the mailbox: the credential was fine, the connection was
 * fine, and the server said no to these bytes or to these recipients. It
 * carries the server's reply verbatim, because "it was refused" without the
 * reason is a sentence somebody can do nothing with, and how final that refusal
 * was - which is what decides whether anything ever tries again.
 */
export class MailRejectedError extends Error {
    public readonly failure: core.MailSendFailure;

    public constructor(failure: core.MailSendFailure) {
        super(core.sendFailureSentence(failure));
        this.name = "MailRejectedError";
        this.failure = failure;
    }
}

/** Port 465 speaks TLS from the first byte; everything else opens in the clear
 *  and upgrades. The same rule the transactional sender uses. */
const IMPLICIT_TLS_PORT = 465;

const CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_TIMEOUT_MS = 60_000;

function transportFor(account: MailSendSource, credential: MailCredential) {
    return createTransport({
        host: account.smtpHost,
        port: account.smtpPort,
        secure: account.smtpSecurity === "tls" || account.smtpPort === IMPLICIT_TLS_PORT,
        auth:
            credential.kind === "password"
                ? { user: credential.user, pass: credential.pass }
                : {
                      type: "OAuth2" as const,
                      user: credential.user,
                      accessToken: credential.accessToken
                  },
        // A server that offers STARTTLS is taken up on it: without this a
        // downgrade would put the credential on a plain socket.
        requireTLS: account.smtpSecurity !== "tls" && account.smtpPort !== IMPLICIT_TLS_PORT,
        connectionTimeout: CONNECT_TIMEOUT_MS,
        greetingTimeout: CONNECT_TIMEOUT_MS,
        socketTimeout: SOCKET_TIMEOUT_MS,
        // Same rule as IMAP: a bridge on this machine signs its own certificate
        // by design, and nowhere else is this relaxed.
        ...(isLoopback(account.smtpHost) ? { tls: { rejectUnauthorized: false } } : {})
    });
}

/** Whether the outgoing server would accept this account. One handshake, no
 *  message. Used by the account form so a mailbox that can read but not send is
 *  found out on the form rather than on somebody's first reply. */
export async function checkSmtp(account: MailSendSource): Promise<void> {
    await withMailCredential(account, async (credential) => {
        const transport = transportFor(account, credential);
        try {
            await transport.verify();
        } catch (caught) {
            throw asMailFailure(caught);
        } finally {
            transport.close();
        }
    });
}

/** One outgoing message, as this app holds it before it becomes MIME. */
export interface OutgoingMessage {
    readonly from: core.MailAddress;
    /** Who actually sent it, when that is not `from`: a delegate writing on the
     *  mailbox holder's behalf (RFC 5322 3.6.2), which a reader's client shows
     *  as "sent by ... on behalf of ...". Absent for everything else. */
    readonly sender?: core.MailAddress;
    readonly to: readonly core.MailAddress[];
    readonly cc: readonly core.MailAddress[];
    readonly bcc: readonly core.MailAddress[];
    readonly replyTo: string;
    readonly subject: string;
    /** Markdown, which is what every editor in Polaris produces. */
    readonly body: string;
    /** A signature written as HTML: its markup, already cleaned, and the text it reads as.
     *  Where that text sits under the delimiter in `body`, the HTML part carries the
     *  markup instead; the plain part keeps the text. */
    readonly signatureHtml?: { readonly html: string; readonly text: string };
    readonly attachments: readonly {
        readonly filename: string;
        readonly contentType: string;
        readonly content: Buffer;
        readonly cid?: string;
    }[];
    /** The Message-Id this answers, with its angle brackets. */
    readonly inReplyTo: string;
    /** The conversation so far, oldest first, with angle brackets. */
    readonly references: readonly string[];
    readonly requestReceipt: boolean;
    /** One emoji when this is a reaction to `inReplyTo` - see `mail-reaction`
     *  in core. Absent or "" for an ordinary message. */
    readonly reaction?: string;
}

/**
 * The parts of a reaction, in the order Google asks for: the reaction between
 * the plain text and the HTML, because some clients show the first part of an
 * alternative and some the last, and either should land on the emoji itself.
 * Passed as alternatives rather than as `text` and `html`, which nodemailer
 * would put ahead of anything else.
 */
function reactionParts(emoji: string): Mail.Options["alternatives"] {
    return [
        { contentType: "text/plain; charset=utf-8", content: emoji },
        {
            contentType: `${core.MAIL_REACTION_TYPE}; charset=utf-8`,
            content: core.mailReactionJson(emoji)
        },
        { contentType: "text/html; charset=utf-8", content: htmlFrom(emoji) }
    ];
}

/**
 * The HTML half of a message, from the Markdown somebody wrote.
 *
 * Mail clients are a decade behind browsers, so this is deliberately plain: no
 * stylesheet, no class names, no layout. What survives everywhere is a document
 * with paragraphs in it, and anything cleverer is a message that renders as a
 * wall of text in Outlook.
 */
function htmlFrom(markdown: string, signature?: OutgoingMessage["signatureHtml"]): string {
    const parts = signature ? spliceSignatureHtml(markdown, signature.text) : null;
    if (!parts || !signature) return `<!doctype html><html><body>${renderMarkdown(markdown)}</body></html>`;
    // Cleaned again on the way out: what was stored is never trusted to still be clean.
    const markup = sanitizeSignatureHtml(signature.html);
    const block = `<div>-- <br>${markup}</div>`;
    return `<!doctype html><html><body>${renderMarkdown(parts.before)}${block}${renderMarkdown(parts.after)}</body></html>`;
}

function renderMarkdown(markdown: string): string {
    // `async: false` makes it a string; the overload still types it as either.
    return markdown.trim()
        ? (marked.parse(markdown, { async: false, gfm: true, breaks: true }) as string)
        : "";
}

/**
 * The plain-text half.
 *
 * Markdown is already the plain-text version of itself, which is the whole
 * reason it is what gets stored: a client that refuses HTML gets something a
 * person wrote rather than tags with the angle brackets stripped out.
 */
function textFrom(markdown: string): string {
    return markdown;
}

/**
 * Build the MIME bytes once.
 *
 * `messageId` names the message where the caller must be able to find it again -
 * a draft's copy on the server - and is otherwise left to the composer to make
 * up. `keepBcc` is for that same copy: a draft somebody picks up in another
 * client must still have its blind copies, and it is in their own mailbox, so
 * nobody else reads the header. Anything sent never keeps it.
 */
/** The bytes, and the name they gave themselves.
 *
 *  The Message-Id is read back off the composed message rather than made up
 *  here, so what is recorded as having been sent is the id the recipient's
 *  server sees and the id a bounce will name. An id invented beside the message
 *  is an id that is right until the day the two disagree. */
export interface ComposedMessage {
    readonly mime: Buffer;
    /** Bare, with no angle brackets, the way every id is stored here. */
    readonly messageId: string;
}

export async function composeMime(
    message: OutgoingMessage,
    extra: { messageId?: string; keepBcc?: boolean } = {}
): Promise<ComposedMessage> {
    const options: Mail.Options = {
        ...(extra.messageId ? { messageId: extra.messageId } : {}),
        from: core.formatAddress(message.from),
        ...(message.sender ? { sender: core.formatAddress(message.sender) } : {}),
        to: message.to.map(core.formatAddress),
        ...(message.cc.length > 0 ? { cc: message.cc.map(core.formatAddress) } : {}),
        ...(message.bcc.length > 0 ? { bcc: message.bcc.map(core.formatAddress) } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        subject: message.subject,
        ...(message.reaction
            ? { alternatives: reactionParts(message.reaction) }
            : { text: textFrom(message.body), html: htmlFrom(message.body, message.signatureHtml) }),
        ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
        ...(message.references.length > 0 ? { references: [...message.references] } : {}),
        attachments: message.attachments.map((file) => ({
            filename: file.filename,
            contentType: file.contentType,
            content: file.content,
            ...(file.cid ? { cid: file.cid, contentDisposition: "inline" as const } : {})
        })),
        // Both headers, because clients are split on which one they honor, and
        // only when the sender asked on this message.
        ...(message.requestReceipt
            ? {
                  headers: {
                      "Disposition-Notification-To": message.from.address,
                      "Return-Receipt-To": message.from.address
                  }
              }
            : {})
    };
    const node = new MailComposer(options).compile();
    if (extra.keepBcc) node.keepBcc = true;
    // Asked for before the build, because this is also what writes one into the
    // headers when the caller named none.
    const messageId = core.bareMessageId(node.messageId());
    return { mime: await node.build(), messageId };
}

/**
 * Send it.
 *
 * `envelope` is passed explicitly so the Bcc recipients are on the envelope and
 * not in the headers: a Bcc that reaches the header is a Bcc that everybody can
 * read, which is the one mistake in a mail client that cannot be taken back.
 * MailComposer strips the Bcc header from the built message for exactly this
 * reason, so the envelope is the only place it is stated.
 */
export async function sendMime(
    account: MailSendSource,
    message: OutgoingMessage,
    mime: Buffer
): Promise<MailSendOutcome> {
    // A refused login happens before the envelope, so nothing has gone when an
    // authorized mailbox is tried once more with a fresh token.
    return withMailCredential(account, (credential) =>
        sendWith(account, credential, message, mime)
    );
}

async function sendWith(
    account: MailSendSource,
    credential: MailCredential,
    message: OutgoingMessage,
    mime: Buffer
): Promise<MailSendOutcome> {
    const transport = transportFor(account, credential);
    const envelope = [...message.to, ...message.cc, ...message.bcc].map((entry) => entry.address);
    try {
        const info = await transport.sendMail({
            envelope: { from: message.from.address, to: envelope },
            raw: mime
        });
        const accepted = addressList(info.accepted);
        const refused = addressList(info.rejected);
        // A server that took the message for nobody has refused it, whatever it
        // answered with. The library resolves this rather than throwing when
        // every recipient was rejected one at a time, and treating it as a send
        // is how a message nobody received is filed in Sent as though it went.
        if (accepted.length === 0) {
            throw new MailRejectedError(
                core.judgeSendFailure({
                    responseCode: 550,
                    code: "EENVELOPE",
                    response: typeof info.response === "string" ? info.response : ""
                })
            );
        }
        return {
            accepted,
            refused,
            response: typeof info.response === "string" ? info.response : ""
        };
    } catch (caught) {
        if (caught instanceof MailRejectedError) throw caught;
        const failure = asMailFailure(caught);
        // A credential is the mailbox's problem and pauses it; anything the
        // server actually answered is this message's problem and must reach the
        // person who wrote it, in the server's own words.
        if (failure instanceof MailAuthError) throw failure;
        const judged = core.judgeSendFailure(caught as core.MailSendFailureInput);
        if (judged.code > 0 || judged.verdict === "permanent") throw new MailRejectedError(judged);
        throw failure;
    } finally {
        transport.close();
    }
}

/** What the outgoing server did with it. */
export interface MailSendOutcome {
    /** The recipients it took. Never empty: none is a refusal. */
    readonly accepted: readonly string[];
    /** The ones it would not take while taking the rest. Almost always empty,
     *  and the one case nobody ever finds out about on their own. */
    readonly refused: readonly string[];
    /** Its final reply, for the record. */
    readonly response: string;
}

/** The library hands back either bare addresses or objects, depending on the
 *  transport. */
function addressList(entries: readonly (string | { address?: string })[] | undefined): string[] {
    return (entries ?? [])
        .map((entry) => (typeof entry === "string" ? entry : (entry.address ?? "")))
        .filter(Boolean)
        .map((address) => address.toLowerCase());
}
