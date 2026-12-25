/**
 * Adding, changing and removing a mailbox.
 *
 * The rule that shapes this file: **nothing is stored until the server has
 * accepted it.** A mailbox row that does not work is worse than no row at all -
 * it sits in the rail failing quietly, and the person who added it has already
 * moved on and will not connect the two. So both servers are tried with the
 * credential first, and a refusal comes back as a message on the form beside the
 * field that caused it.
 *
 * The second rule: the credential exists in one shape here and one only. It
 * arrives, it is tried, it is sealed, and the plain text is never written
 * anywhere - not into a log line, not into an audit entry, not into the object
 * a screen is handed.
 */

import type { MailShelf } from "@/lib/mailbox/shelf";
import { checkSmtp } from "./send";
import { checkImap } from "./imap";
import { prisma } from "@polaris/db";
import { syncAccount } from "./sync";
import * as core from "@polaris/core";
import { MailAuthError } from "./credentials";
import { REFUSAL_ENDED } from "./refusals";
import { settleRefusalNotices } from "./refused";
import { removeAccountUploads } from "./uploads";
import { accountSignatureText, sanitizeSignatureHtml } from "./signature-html";
import { recordAudit } from "@/lib/audit-service";
import { ownedAccount, ownedAccounts } from "./access";
import { grantsMailAccess, sealMailSecret } from "./credentials";

/** What a screen may know about a mailbox. Never the credential, and never the
 *  server's own words about an internal failure. */
export interface MailAccountView {
    readonly id: string;
    readonly address: string;
    readonly displayName: string;
    readonly label: string;
    readonly color: string | null;
    readonly service: string;
    readonly serviceName: string;
    readonly auth: "password" | "oauth";
    /** The linked account authorizing it, for `oauth`. */
    readonly connectionId: string | null;
    /** The login, where it is not the address. Not a secret: it is what the
     *  edit form has to show to be changed. */
    readonly username: string;
    readonly imapHost: string;
    readonly imapPort: number;
    readonly imapSecurity: string;
    readonly smtpHost: string;
    readonly smtpPort: number;
    readonly smtpSecurity: string;
    readonly state: string;
    readonly stateDetail: string;
    readonly lastSyncAt: string | null;
    /** The last time the server accepted it, which says why it may be refused now. */
    readonly lastOkAt: string | null;
    readonly refusedSince: string | null;
    readonly lastRefusedAt: string | null;
    /** An authorized mailbox whose provider refused the grant: the one refusal
     *  reconnecting fixes. */
    readonly grantRefused: boolean;
    readonly notify: boolean;
    readonly unified: boolean;
    readonly appendToSent: boolean;
    readonly signature: string;
    readonly signatureAboveQuote: boolean;
    readonly remoteContent: string;
    readonly nameTrackers: boolean;
    readonly answerReceipts: boolean;
    readonly cleanLinks: boolean;
    readonly signatureAuto: string;
    /** "text": `signature`, written in the editor; "html": `signatureHtml`, pasted. */
    readonly signatureFormat: "text" | "html";
    readonly signatureHtml: string;
    /** The signature the composer puts in, as text, whichever way it is written. */
    readonly signatureText: string;
    readonly securityKeepMinutes: number;
    /** Whether Polaris judges this mailbox's arriving mail for itself. */
    readonly spamFilter: boolean;
    /** How long the trash keeps what was thrown away, in days. Zero is until
     *  somebody empties it. */
    readonly trashKeepDays: number;
    /** Whether a delegate who may reply sends as this address rather than on
     *  its behalf - see `MailAccount.delegateSendAs`. */
    readonly delegateSendAs: boolean;
    readonly vacationEnabled: boolean;
    readonly pollSeconds: number;
    readonly position: number;
    /** The organization whose work this mailbox is part of, or null. */
    readonly orgId: string | null;
}

type AccountRow = Awaited<ReturnType<typeof ownedAccount>>;

export function accountView(row: AccountRow): MailAccountView {
    return {
        id: row.id,
        address: row.address,
        displayName: row.displayName,
        label: row.label,
        color: row.color,
        service: row.service,
        serviceName: core.findMailService(row.service)?.name ?? "",
        auth: row.auth === "oauth" ? "oauth" : "password",
        connectionId: row.connectionId,
        username: row.username,
        imapHost: row.imapHost,
        imapPort: row.imapPort,
        imapSecurity: row.imapSecurity,
        smtpHost: row.smtpHost,
        smtpPort: row.smtpPort,
        smtpSecurity: row.smtpSecurity,
        state: row.state,
        stateDetail: row.stateDetail,
        lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
        lastOkAt: row.lastOkAt?.toISOString() ?? null,
        refusedSince: row.refusedSince?.toISOString() ?? null,
        lastRefusedAt: row.lastRefusedAt?.toISOString() ?? null,
        grantRefused: row.grantRefused,
        notify: row.notify,
        unified: row.unified,
        appendToSent: row.appendToSent,
        signature: row.signature,
        signatureAboveQuote: row.signatureAboveQuote,
        remoteContent: row.remoteContent,
        nameTrackers: row.nameTrackers,
        answerReceipts: row.answerReceipts,
        cleanLinks: row.cleanLinks,
        signatureAuto: row.signatureAuto,
        signatureFormat: row.signatureFormat === "html" ? "html" : "text",
        signatureHtml: row.signatureHtml,
        signatureText: accountSignatureText(row),
        securityKeepMinutes: row.securityKeepMinutes,
        spamFilter: row.spamFilter,
        trashKeepDays: row.trashKeepDays,
        delegateSendAs: row.delegateSendAs,
        vacationEnabled: row.vacationEnabled,
        pollSeconds: row.pollSeconds,
        position: row.position,
        orgId: row.orgId ?? null
    };
}

export async function listAccountViews(
    userId: string,
    shelfOrgId: MailShelf
): Promise<MailAccountView[]> {
    return (await ownedAccounts(userId, shelfOrgId)).map(accountView);
}

/** Raised when a mailbox cannot be added for a reason the person can fix, with
 *  the sentence to put on the form. */
export class MailSetupError extends Error {
    /** The field to point at, where one field is at fault. */
    public readonly field: string;

    public constructor(message: string, field = "") {
        super(message);
        this.name = "MailSetupError";
        this.field = field;
    }
}

/**
 * Add a mailbox.
 *
 * The order is deliberate. The address is claimed first, because two rows for
 * one mailbox is a mess that shows up as duplicated mail rather than as an
 * error. Then IMAP, because it is the one that fails - a wrong password fails
 * here, and failing on IMAP is a sentence about the password rather than about
 * sending. Then SMTP, which fails separately often enough (a provider that
 * allows reading and blocks sending) to be worth its own message.
 */
export async function addAccount(
    userId: string,
    setup: core.MailAccountSetup,
    /** Whose work the mailbox is part of, and therefore which shelf it appears
     *  on. Null is somebody's own. */
    orgId: string | null,
    /** Who is doing it, when that is not the person it is for - an organization
     *  handing out the company address. Only the audit line differs: the mailbox
     *  that comes out belongs to `userId` and to nobody else. */
    byId: string = userId
): Promise<MailAccountView> {
    const existing = await prisma.mailAccount.findFirst({
        where: { userId, address: setup.address },
        select: { id: true }
    });
    if (existing) throw new MailSetupError("That mailbox is already here.", "address");

    const service = setup.provider ? core.findMailService(setup.provider) : null;
    const connectionId = setup.auth === "oauth" ? await usableConnection(userId, setup) : null;

    const sealed =
        setup.auth === "password" && setup.password ? sealMailSecret(setup.password) : null;
    const candidate = {
        address: setup.address,
        username: setup.username,
        auth: setup.auth,
        service: service?.slug ?? "",
        connectionId,
        encryptedSecret: sealed?.encryptedSecret ?? null,
        secretNonce: sealed?.secretNonce ?? null,
        secretKeyId: sealed?.secretKeyId ?? null,
        imapHost: setup.imap.host,
        imapPort: setup.imap.port,
        imapSecurity: setup.imap.security,
        smtpHost: setup.smtp.host,
        smtpPort: setup.smtp.port,
        smtpSecurity: setup.smtp.security
    };

    await tryServer(() => checkImap(candidate), "imapHost");
    await tryServer(() => checkSmtp(candidate), "smtpHost");

    const last = await prisma.mailAccount.findFirst({
        where: { userId, orgId },
        orderBy: { position: "desc" },
        select: { position: true }
    });

    const created = await prisma.mailAccount.create({
        data: {
            userId,
            orgId,
            ...candidate,
            displayName: setup.displayName,
            label: setup.label,
            // A service that files its own copy into Sent must not have a second
            // one appended, or everything sent is there twice. Decided here from
            // what the service is, and its owner can still change it.
            appendToSent: !service?.sentIsAutomatic,
            state: "ok",
            lastOkAt: new Date(),
            position: (last?.position ?? -1) + 1
        },
        select: { id: true }
    });

    await recordAudit({
        actorId: byId,
        action: "mail.account.add",
        targetType: "mail-account",
        targetId: created.id,
        // The address and how it was authorized. Never the credential, and never
        // the host, which is derivable from the address and is nobody's business
        // in an audit log they did not ask for. `for` appears only when somebody
        // else did this, which is the whole point of recording it.
        metadata: {
            address: setup.address,
            auth: setup.auth,
            ...(orgId ? { orgId } : {}),
            ...(byId === userId ? {} : { for: userId })
        }
    });

    // The first sync runs behind the redirect rather than in front of it: a
    // large mailbox takes minutes, and a form that waits for it is a form
    // somebody thinks has hung. What they see is the mailbox, syncing.
    void syncAccount(created.id).catch(() => undefined);

    return accountView(await ownedAccount(userId, created.id));
}

/**
 * The linked account authorizing an OAuth mailbox, checked before anything is
 * stored.
 *
 * Two ways this fails and both are worth their own sentence: the link is gone or
 * belongs to somebody else, and the link exists but was granted for the calendar
 * rather than the mailbox. The second is the common one, because somebody who
 * connected Google months ago has a link that reaches everything except their
 * mail, and "authorize it again" is the only thing that fixes it.
 */
async function usableConnection(
    userId: string,
    setup: Pick<core.MailAccountSetup, "connectionId">
): Promise<string> {
    if (!setup.connectionId)
        throw new MailSetupError(
            "Choose the account that authorizes this mailbox.",
            "connectionId"
        );
    const link = await prisma.userConnection.findFirst({
        where: { id: setup.connectionId, userId },
        select: { id: true, provider: true, scope: true }
    });
    if (!link)
        throw new MailSetupError(
            "That authorized account is not linked here any more.",
            "connectionId"
        );
    if (!grantsMailAccess(link.provider, link.scope)) {
        throw new MailSetupError(
            "That account is linked, but it has not been given access to its mail. Authorize it again from here.",
            "connectionId"
        );
    }
    return link.id;
}

/** Run one server check and turn its refusal into a message on a field. */
async function tryServer(check: () => Promise<void>, field: string): Promise<void> {
    try {
        await check();
    } catch (caught) {
        if (caught instanceof MailAuthError) {
            throw new MailSetupError(caught.message, field === "imapHost" ? "password" : field);
        }
        throw new MailSetupError(
            field === "imapHost"
                ? "Polaris could not reach the incoming server. Check the name and the port."
                : "Polaris could not reach the outgoing server. Check the name and the port.",
            field
        );
    }
}

/**
 * Change how a mailbox connects - its servers, its login, its password or the
 * account that authorizes it - and what it is called.
 *
 * The rule `addAccount` keeps holds here too: nothing about the connection is
 * stored until both servers have accepted it. A new password that is refused
 * comes back as a sentence beside the password box and the one that worked
 * yesterday stays where it was, so a typo on this form can never be what stops a
 * mailbox syncing.
 *
 * A blank password keeps the stored one, and it is that stored one that is
 * tried - but only against the servers and login it was entered for. A change to
 * any of them needs the password typed again: a stored secret is never sent to a
 * server nobody entered it for. When only the name, the label or the color
 * changed, nothing is tried at all: renaming a mailbox must not fail because its
 * server is having a bad minute. A refused mailbox is always tried, because
 * pressing save on it is somebody asking whether it works now.
 *
 * The address is not changed here - see `mailAccountUpdateSchema` for why.
 */
export async function updateAccount(
    userId: string,
    accountId: string,
    update: core.MailAccountUpdate
): Promise<MailAccountView> {
    const account = await ownedAccount(userId, accountId);
    const named = { displayName: update.displayName, label: update.label, color: update.color };

    const movesServers =
        update.username !== account.username ||
        update.imap.host !== account.imapHost ||
        update.imap.port !== account.imapPort ||
        update.imap.security !== account.imapSecurity ||
        update.smtp.host !== account.smtpHost ||
        update.smtp.port !== account.smtpPort ||
        update.smtp.security !== account.smtpSecurity;
    const reconnecting =
        update.password !== "" ||
        account.state === "auth" ||
        update.auth !== account.auth ||
        (update.auth === "oauth" && update.connectionId !== account.connectionId) ||
        movesServers;

    if (!reconnecting) {
        await prisma.mailAccount.update({ where: { id: accountId }, data: named });
        return accountView(await ownedAccount(userId, accountId));
    }

    const connectionId = update.auth === "oauth" ? await usableConnection(userId, update) : null;
    // The password this is tried with: the one typed, or - left blank - the one
    // already stored. A mailbox moving from an authorization to a password has
    // none stored, and blank there is a missing password, not a kept one.
    const keeps = update.auth === "password" && update.password === "";
    if (keeps && (account.auth !== "password" || !account.encryptedSecret)) {
        throw new MailSetupError("Enter the password for this mailbox.", "password");
    }
    if (keeps && movesServers) {
        throw new MailSetupError(
            "The servers or login changed, so enter the password again.",
            "password"
        );
    }
    const secret =
        update.auth === "oauth"
            ? { encryptedSecret: null, secretNonce: null, secretKeyId: null }
            : keeps
              ? {
                    encryptedSecret: account.encryptedSecret,
                    secretNonce: account.secretNonce,
                    secretKeyId: account.secretKeyId
                }
              : sealMailSecret(update.password);

    const connection = {
        username: update.username,
        auth: update.auth,
        connectionId,
        imapHost: update.imap.host,
        imapPort: update.imap.port,
        imapSecurity: update.imap.security,
        smtpHost: update.smtp.host,
        smtpPort: update.smtp.port,
        smtpSecurity: update.smtp.security
    };
    const candidate = {
        ...connection,
        ...secret,
        address: account.address,
        service: account.service
    };

    await tryServer(() => checkImap(candidate), "imapHost");
    await tryServer(() => checkSmtp(candidate), "smtpHost");

    await prisma.mailAccount.update({
        where: { id: accountId },
        data: {
            ...named,
            ...connection,
            // A kept password is not written back: it is the same bytes.
            ...(keeps ? {} : secret),
            // It works - both servers just said so - which is what ends a
            // refusal. The next refusal after this is news again.
            state: "ok",
            stateDetail: "",
            lastOkAt: new Date(),
            ...REFUSAL_ENDED
        }
    });
    await settleRefusalNotices(account.userId, accountId);

    await recordAudit({
        actorId: userId,
        action: "mail.account.update",
        targetType: "mail-account",
        targetId: accountId,
        // Whether the credential changed, never what it is.
        metadata: {
            address: account.address,
            auth: update.auth,
            credential: update.auth === "oauth" ? "authorization" : keeps ? "kept" : "replaced",
            servers: movesServers ? "changed" : "kept"
        }
    });

    // Picked up now rather than on the next tick: a mailbox that was refused
    // has been silent for a while, and the mail it missed is the point.
    void syncAccount(accountId, { force: true }).catch(() => undefined);

    return accountView(await ownedAccount(userId, accountId));
}

/** What can be changed about a mailbox without reconnecting it. */
/** Change a mailbox's settings. Only the fields in `edit` are written - an
 *  absent one is left as it is, never put back to a default. */
export async function editAccount(
    userId: string,
    accountId: string,
    edit: core.MailAccountPatch
): Promise<MailAccountView> {
    await ownedAccount(userId, accountId);
    const data = Object.fromEntries(
        Object.entries(edit).filter(([, value]) => value !== undefined)
    ) as core.MailAccountPatch;
    // What is stored is what is sent: the screen's preview cleaned it the same way.
    if (data.signatureHtml !== undefined) data.signatureHtml = sanitizeSignatureHtml(data.signatureHtml);
    await prisma.mailAccount.update({ where: { id: accountId }, data });
    return accountView(await ownedAccount(userId, accountId));
}

/** The privacy switches, which are per mailbox because a work one and a
 *  personal one are not the same decision. */
export async function setAccountPrivacy(
    userId: string,
    accountId: string,
    privacy: core.MailPrivacy
): Promise<MailAccountView> {
    await ownedAccount(userId, accountId);
    await prisma.mailAccount.update({ where: { id: accountId }, data: privacy });
    return accountView(await ownedAccount(userId, accountId));
}

/**
 * Turn Polaris' own junk filter on or off for one mailbox.
 *
 * Per mailbox, like every other reading decision here: somebody can want it on
 * for the address the world writes to and off for the one only their colleagues
 * use. Switching it off changes what happens to mail arriving after that and
 * never moves or rescans what is already here - a setting that reshuffled
 * somebody's inbox behind them would be worse than the setting being wrong.
 */
export async function setSpamFilter(
    userId: string,
    accountId: string,
    on: boolean
): Promise<MailAccountView> {
    await ownedAccount(userId, accountId);
    await prisma.mailAccount.update({ where: { id: accountId }, data: { spamFilter: on } });
    return accountView(await ownedAccount(userId, accountId));
}

/** The out-of-office reply. Turning it on clears who has already been answered,
 *  so a second holiday does not stay silent to everybody who wrote during the
 *  first one. */
export async function setVacation(
    userId: string,
    accountId: string,
    vacation: {
        enabled: boolean;
        subject: string;
        body: string;
        startsAt: Date | null;
        endsAt: Date | null;
        repeatDays: number;
    }
): Promise<MailAccountView> {
    const account = await ownedAccount(userId, accountId);
    await prisma.$transaction(async (tx) => {
        await tx.mailAccount.update({
            where: { id: accountId },
            data: {
                vacationEnabled: vacation.enabled,
                vacationSubject: vacation.subject,
                vacationBody: vacation.body,
                vacationStartsAt: vacation.startsAt,
                vacationEndsAt: vacation.endsAt,
                vacationRepeatDays: vacation.repeatDays
            }
        });
        if (vacation.enabled && !account.vacationEnabled) {
            await tx.mailAutoReply.deleteMany({ where: { accountId } });
        }
    });
    return accountView(await ownedAccount(userId, accountId));
}

/**
 * Take a mailbox off Polaris.
 *
 * Everything Polaris holds about it goes with it, which is more than the cached
 * mail: its folders and conversations, its filters, templates and signature, the
 * addresses it may send as, its drafts, its contacts and trusted senders, the
 * subscriptions it found, and what its spam filter learned. All of that hangs
 * off the mailbox row and is deleted by the database when it goes - see the
 * cascades on `MailAccount` in the schema, which is where this rule is actually
 * written.
 *
 * Two things are deliberately NOT deleted, and the screen that asks says both:
 * the mail on the server, which Polaris never had, and the outside account
 * authorizing it, which is a link on somebody's profile and may be authorizing a
 * calendar or a drive as well.
 *
 * The files somebody attached to a draft are the one thing a cascade cannot
 * finish: the rows go with the drafts, and the bytes sit on a disk with nothing
 * left pointing at them. So they are taken off first, while the paths can still
 * be read.
 */
export async function removeAccount(userId: string, accountId: string): Promise<void> {
    const account = await ownedAccount(userId, accountId);
    await removeAccountUploads(accountId).catch(() => undefined);
    await prisma.mailAccount.delete({ where: { id: accountId } });
    await settleRefusalNotices(account.userId, accountId);
    // Whoever it was lent to stops reading it with it.
    const { dropGrantsFor } = await import("@/lib/access/grants");
    await dropGrantsFor("mail.mailbox", accountId);
    await recordAudit({
        actorId: userId,
        action: "mail.account.remove",
        targetType: "mail-account",
        targetId: accountId,
        metadata: { address: account.address }
    });
}

/** Reorder the rail. The whole list is sent rather than the move, the way the
 *  chat rail does it: a reorder that arrives as one statement cannot land
 *  half-applied. */
export async function reorderAccounts(
    userId: string,
    shelfOrgId: MailShelf,
    orderedIds: readonly string[]
): Promise<void> {
    // One shelf's rail at a time, which is the only rail anybody can drag.
    const mine = new Set((await ownedAccounts(userId, shelfOrgId)).map((account) => account.id));
    const wanted = orderedIds.filter((id) => mine.has(id));
    await prisma.$transaction(
        wanted.map((id, index) =>
            prisma.mailAccount.update({ where: { id }, data: { position: index } })
        )
    );
}

/** Write down that a pass was tried, without saying how it went. A failure
 *  still inside the grace leaves the rail as it was, and this is what keeps the
 *  next try on the mailbox's own interval instead of the next tick. */
export async function recordAccountAttempt(accountId: string): Promise<void> {
    await prisma.mailAccount.updateMany({
        where: { id: accountId },
        data: { lastSyncAt: new Date() }
    });
}

/** Write down what the last conversation with the server came to, so the rail
 *  can say so without asking again. A mailbox that was not working and now is
 *  has its refusal notices answered, so the bell stops asking for a fix. */
export async function recordAccountState(
    accountId: string,
    state: "ok" | "auth" | "unreachable",
    detail = ""
): Promise<void> {
    const now = new Date();
    const data = {
        state,
        stateDetail: detail,
        lastSyncAt: now,
        ...(state === "ok" ? { lastOkAt: now, ...REFUSAL_ENDED } : {})
    };
    if (state === "ok") {
        const steady = await prisma.mailAccount.updateMany({
            where: { id: accountId, state: "ok" },
            data
        });
        if (steady.count > 0) return;
        const recovered = await prisma.mailAccount.update({
            where: { id: accountId },
            data,
            select: { userId: true }
        });
        await settleRefusalNotices(recovered.userId, accountId);
        return;
    }
    await prisma.mailAccount.update({ where: { id: accountId }, data });
}
