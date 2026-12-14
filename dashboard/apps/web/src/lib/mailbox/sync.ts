/**
 * Keeping Polaris's copy of a mailbox in step with the server's.
 *
 * The whole design rests on one decision: **the server is right about
 * everything.** Polaris never invents a message, never keeps one the server has
 * dropped, and never disagrees with a flag. What it holds is a window onto the
 * newest part of each folder, wide enough that scrolling feels instant and
 * narrow enough that adding a mailbox with two hundred thousand messages in it
 * finishes in under a minute.
 *
 * A pass costs four commands per folder and no more:
 *
 * 1. Open it, and read what the server says about it - how many messages, which
 *    uid comes next, and its uid validity.
 * 2. If the validity has moved, every uid held here means nothing and the folder
 *    is emptied. It happens rarely and it is the one thing that silently
 *    corrupts a mail cache when it is not handled.
 * 3. Fetch envelopes for the uids arrived since last time, or for the newest
 *    page if this is the first pass.
 * 4. Ask for the flags that have changed since the last modseq, where the server
 *    keeps one, and reconcile deletions from a uid search.
 *
 * A pass also brings down the bodies of the mail somebody is likely to open -
 * see `warmBodies`. Every other mail client stores a message when it arrives,
 * and it is the whole difference between opening one instantly and waiting for
 * a connection, a login and a fetch to somebody else's IMAP server.
 */

import { prisma } from "@polaris/db";
import { publishMail } from "./live";
import * as core from "@polaris/core";
import { replyIfAway } from "./vacation";
import { ACCOUNT_COLUMNS } from "./access";
import { decodePart, unflow } from "./decode";
import { rememberContacts } from "./contacts";
import { applyRulesToMessage, filterHeaderNames } from "./rules";
import { heldFlags } from "./pending-flags";
import { MailAuthError } from "./credentials";
import { addressesFrom, asJson } from "./json";
import { recordAccountAttempt, recordAccountState } from "./accounts";
import { missingFromWindow, nextCursor } from "./folder-window";
import { reconcileDeletions } from "./reconcile-deletions";
import { forgetRemoved, isRemoved, removedFrom, withoutRemoved } from "./removed-uids";
import { readUntilLanded } from "./settle-landing";
import { getSetting } from "@/lib/setting-store";
import { recordCredentialRefusal } from "./refused";
import { recordSubscription } from "./subscriptions";
import { fileJudgedJunk, judgeArrival } from "./spam";
import { importingNow, isLiveArrival } from "./dymo-spam";
import { MailUnreachableError, withImap } from "./imap";
import { readShape, type MessageShape } from "./structure";
import { reconcileAttachments } from "./attachment-rows";
import { WATCHED_POLL_SECONDS, watchedReaders } from "./watch";
import { failureIsNews, mayTryMailbox, REFUSED_RETRY_MIN_MS } from "./refusals";
import type { ImapFlow, MessageAddressObject, MessageEnvelopeObject } from "imapflow";

/** How many messages of a folder are held. Four hundred is roughly two years of
 *  a working inbox and about eight screens of scrolling; past it the answer is
 *  the search box, which asks the server. */
const WINDOW = 400;

/** Uids per folder that a pass read and chose not to store - Polaris' own draft
 *  copies - so the window refill does not fetch them again on every pass. */
const unstored = new Map<string, Set<number>>();

/** A folder with no role and nobody subscribed to it is not synced: an IMAP
 *  account has dozens, and syncing all of them is why other clients take an hour
 *  to add one. */
function worthSyncing(folder: { role: string; subscribed: boolean; hidden: boolean }): boolean {
    return !folder.hidden && (folder.role !== "none" || folder.subscribed);
}

/**
 * Which folder is worth having first.
 *
 * A first pass is one connection working through every folder in turn, up to
 * four hundred envelopes each, and on a large Gmail that is minutes. What decides
 * whether those minutes are felt is the order: the folders used to be walked in
 * alphabetical order of their role, which on Gmail put "all" - a copy of every
 * message in the account - ahead of the inbox, and left somebody who had just
 * connected their mailbox looking at an empty inbox while Polaris read All Mail.
 *
 * So the inbox is first, then the folders somebody moves mail into and reads,
 * then the ones they look at rarely. "all" is deliberately last: every message
 * in it is in another folder too, so it is the one folder whose absence costs
 * nothing for the longest.
 */
const SYNC_ORDER: readonly string[] = [
    "inbox",
    "sent",
    "drafts",
    "archive",
    "junk",
    "trash",
    // Anything somebody subscribed to that has no role of its own sits here, by
    // being neither named above nor "all".
    "none",
    "all"
];

function syncRank(role: string): number {
    const at = SYNC_ORDER.indexOf(role);
    return at === -1 ? SYNC_ORDER.indexOf("none") : at;
}

/**
 * One pass over one account.
 *
 * Never throws: a mailbox that cannot be reached leaves its reason on itself and
 * the rail says so. Throwing would mean one dead mailbox stopping the sweep for
 * every other account on the instance.
 *
 * A mailbox whose credential was refused is not tried again until its backoff
 * has passed (`mayTryMailbox`), whoever asks - the sweep, a watching tab, the
 * rail's refresh. `force` is for the one caller that is a person asking for a
 * single try: the Check now button, and a credential that was just replaced.
 */
export async function syncAccount(
    accountId: string,
    options: { readonly force?: boolean } = {}
): Promise<void> {
    // One pass per mailbox at a time, whoever asked. The scheduled sweep, the
    // Check for new mail button and the fast pass a watching tab drives all
    // reach here, and two at once is two IMAP sessions on the same account -
    // which is how a client gets rate limited by Gmail. The second caller joins
    // the first rather than being turned away, so a button press during a
    // scheduled pass still finishes before the screen redraws.
    const running = passes().get(accountId);
    if (running) return running;
    // Taken now rather than when the chain gets there: a folder catch-up that
    // starts after this pass waits for the pass, and one this pass waited for
    // in turn would be the two waiting on each other.
    const folderRuns = folderRunsOf(accountId);
    const pass = settleOlder(accountId)
        .then(() => Promise.allSettled(folderRuns))
        .then(() => onePass(accountId, options.force === true))
        .finally(() => passes().delete(accountId));
    passes().set(accountId, pass);
    return pass;
}

/** In flight, by mailbox. On `globalThis` for the same reason the live bus is:
 *  a dev server re-evaluates the module and a fresh map would lose the guard. */
const PASSES = Symbol.for("polaris.mail.passes");

function passes(): Map<string, Promise<void>> {
    const held = globalThis as { [PASSES]?: Map<string, Promise<void>> };
    held[PASSES] ??= new Map();
    return held[PASSES];
}

async function onePass(accountId: string, force: boolean): Promise<void> {
    const account = await prisma.mailAccount.findUnique({
        where: { id: accountId },
        select: ACCOUNT_COLUMNS
    });
    if (!account) return;
    // A refused credential is not offered to the server again on every tick. A
    // provider that watches a login fail every twenty seconds locks the account,
    // and that is worse than any amount of mail arriving late.
    if (!mayTryMailbox(account, { force })) return;

    // Where the pass was when it failed, for the log line: "Socket timeout" on
    // its own does not say whether it was the login, the folder list or one
    // folder's fetch that the server sat on.
    const started = Date.now();
    let step = "connecting";
    // Whether this pass changed anything a screen draws. Most passes change
    // nothing - a mailbox watched every twenty seconds is mostly a mailbox where
    // nothing arrived - and a frame announcing that sent every open tab of the
    // person back to recount its unread mail and ask what arrived, several
    // times a minute per tab, for an answer identical to the last one.
    let moved = false;
    try {
        // Read before the pass rather than during it, so every folder decides
        // against the same line. Mail arriving in the meantime is newer than the
        // edge and therefore inside the window whatever it does, so the pass
        // holds at most a few more than `BODIES_KEPT` - and the next one, which
        // reads the edge again, settles it.
        const edge = await bodyWindowEdge(account.id);
        await withImap(account, async (client) => {
            step = "listing folders";
            if (await syncFolders(client, account.id)) moved = true;
            const folders = await prisma.mailFolder.findMany({
                where: { accountId: account.id }
            });
            folders.sort((left, right) => syncRank(left.role) - syncRank(right.role));
            for (const folder of folders) {
                if (!worthSyncing(folder)) continue;
                step = `folder ${folder.role}`;
                if (await syncFolder(client, account, folder, edge)) moved = true;
            }
        });
        // After the connection is closed, because this is database work and
        // holding somebody else's IMAP session open through it buys nothing.
        if (edge) await pruneBodies(account.id, edge);
        await recordAccountState(accountId, "ok");
        // Back from refused or unreachable is news to the rail; ok again is not.
        if (account.state !== "ok") moved = true;
    } catch (caught) {
        const auth = caught instanceof MailAuthError;
        // A refusal is said to the owner once and spaces the next try out; see
        // `refused.ts`. Anything else is a retry on the ordinary interval.
        if (auth || failureIsNews(account)) moved = true;
        if (auth) {
            await recordCredentialRefusal(accountId, caught.message, {
                grantRefused: caught.grantRefused
            });
        } else if (account.state === "auth") {
            // Unreachable while refused says nothing about the credential, so it
            // stays refused: flipping to unreachable and back would announce the
            // same refusal a second time.
            await recordAccountAttempt(accountId);
        } else if (failureIsNews(account)) await recordAccountState(accountId, "unreachable");
        else await recordAccountAttempt(accountId);
        if (!auth) {
            // The server's own words are useful once, in the log. They name hosts
            // and internal paths, so they never reach the screen.
            //
            // `detail` rather than `message`, and the difference is the whole
            // value of the line: an unreachable failure's `message` is Polaris'
            // own generic sentence, so logging it wrote "Polaris could not reach
            // this mail server" into the log - the thing the reader had already
            // been told, in the one place that exists to say what actually
            // happened. What the server said is on `detail`.
            console.warn(
                "mail sync failed",
                accountId,
                `${step} after ${Math.round((Date.now() - started) / 1000)}s:`,
                caught instanceof MailUnreachableError
                    ? caught.detail || caught.message
                    : caught instanceof Error
                      ? caught.message
                      : caught
            );
        }
    }
    if (moved) publishMail({ accountId, kind: "folders", actorId: account.userId });
}

/**
 * One folder brought up to date now, on a connection of its own.
 *
 * For the inbox listener (`idle.ts`): the server has just said the folder moved,
 * and a whole pass over every folder to find one message is what made new mail
 * take as long as it did. It is the same `syncFolder` a pass runs, so the rules,
 * the junk filter, the away reply and the live frame happen exactly as they
 * would have - just sooner.
 *
 * Kept out of the way of a pass: it waits for one already running (which may
 * have read this folder before the mail landed), and a pass that starts after it
 * waits for it in turn - two sessions storing the same rows at once is how a
 * rule runs twice. A burst of notices while it runs is one more catch-up, not
 * one each, and none at all when a pass is queued behind it, since that pass
 * reads the folder anyway.
 *
 * Never throws, and never moves the account's own state or its `lastSyncAt`:
 * those describe whole passes, and the schedule reads them.
 */
export function syncFolderNow(accountId: string, folderId: string): Promise<void> {
    const running = folderPasses().get(folderId);
    if (running) {
        running.again = true;
        return running.run;
    }
    // Both taken now, for the reason `syncAccount` takes its own: whatever
    // starts after this waits for it, and waiting for that in turn would be the
    // two waiting on each other.
    const ahead = passes().get(accountId);
    const older = settleOlder(accountId);
    const entry: FolderPass = { accountId, again: false, run: Promise.resolve() };
    entry.run = (async () => {
        if (ahead) await ahead.catch(() => undefined);
        await older;
        do {
            entry.again = false;
            await oneFolderPass(accountId, folderId);
            // A pass that exists now was started after this one and is waiting
            // for it, and it reads this folder too.
        } while (entry.again && !passes().has(accountId));
    })().finally(() => folderPasses().delete(folderId));
    folderPasses().set(folderId, entry);
    return entry.run;
}

interface FolderPass {
    readonly accountId: string;
    /** Set when the server spoke again while this one was running. */
    again: boolean;
    run: Promise<void>;
}

const FOLDER_PASSES = Symbol.for("polaris.mail.folder-passes");

function folderPasses(): Map<string, FolderPass> {
    const held = globalThis as { [FOLDER_PASSES]?: Map<string, FolderPass> };
    held[FOLDER_PASSES] ??= new Map();
    return held[FOLDER_PASSES];
}

function folderRunsOf(accountId: string): Promise<void>[] {
    return [...folderPasses().values()]
        .filter((entry) => entry.accountId === accountId)
        .map((entry) => entry.run);
}

async function oneFolderPass(accountId: string, folderId: string): Promise<void> {
    const account = await prisma.mailAccount.findUnique({
        where: { id: accountId },
        select: ACCOUNT_COLUMNS
    });
    // A refused credential is retried by the passes on their backoff, never on
    // a notice from the server.
    if (!account || account.state === "auth") return;
    try {
        await withImap(account, async (client) => {
            await catchUpFolder(client, accountId, folderId);
            const folder = await prisma.mailFolder.findUnique({
                where: { id: folderId },
                select: { path: true }
            });
            if (!folder) return;
            // The rail's number is the server's own figure, which a pass reads
            // with the folder list. One folder's worth of it, so the count beside
            // the inbox moves with the message that arrived in it.
            const status = await client.status(folder.path, { unseen: true });
            if (typeof status.unseen === "number") {
                await prisma.mailFolder.update({
                    where: { id: folderId },
                    data: { unread: status.unseen }
                });
            }
        });
    } catch (caught) {
        // The same answer a pass gives a refusal, so the listener and the
        // passes stop offering the credential together.
        if (caught instanceof MailAuthError) {
            await recordCredentialRefusal(accountId, caught.message, {
                grantRefused: caught.grantRefused
            }).catch(() => undefined);
        } else {
            console.warn(
                "mail folder catch-up failed",
                accountId,
                caught instanceof MailUnreachableError
                    ? caught.detail || caught.message
                    : caught instanceof Error
                      ? caught.message
                      : caught
            );
        }
    }
    publishMail({ accountId, kind: "folders", actorId: account.userId });
}

/* -------------------------------------------------------------------------- */
/* Folders                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Bring the folder list in line with the server's.
 *
 * A folder the server no longer lists is deleted here, with everything cached in
 * it - it is a cache, and a folder that does not exist is not something to keep
 * a copy of. What survives is what Polaris added: a label applied to a message
 * finds its way back by the message's own header id when the message reappears
 * somewhere else.
 */
/** Brings the folder list and its counts up to date, and says whether any of
 *  it moved - what decides whether the pass is worth a frame to the open tabs. */
async function syncFolders(client: ImapFlow, accountId: string): Promise<boolean> {
    const listed = await client.list({ statusQuery: { messages: true, unseen: true } });
    const seen = new Set<string>();
    let moved = false;

    for (const entry of listed) {
        // A folder that cannot hold messages is a heading in somebody's tree,
        // not a place to sync.
        if (entry.flags.has("\\Noselect") || entry.flags.has("\\NonExistent")) continue;
        seen.add(entry.path);
        const { role, flagged } = core.folderRoleFrom(
            entry.path,
            [...entry.flags],
            entry.delimiter
        );
        const existing = await prisma.mailFolder.findUnique({
            where: { accountId_path: { accountId, path: entry.path } },
            select: {
                id: true,
                subscribed: true,
                roleLocked: true,
                delimiter: true,
                name: true,
                role: true,
                roleFlagged: true,
                total: true,
                unread: true
            }
        });
        const data = {
            delimiter: entry.delimiter || "/",
            name: core.folderLabel(entry.path, entry.delimiter),
            // A role its owner chose survives every pass. Reading it off the
            // server again would forget what they told us, which is what makes
            // "this one is my Trash" worth asking for at all.
            ...(existing?.roleLocked ? {} : { role, roleFlagged: flagged }),
            total: entry.status?.messages ?? 0,
            unread: entry.status?.unseen ?? 0
        };
        if (existing) {
            if (folderMoved(existing, data)) moved = true;
            await prisma.mailFolder.update({ where: { id: existing.id }, data });
        } else {
            moved = true;
            await prisma.mailFolder.create({
                data: {
                    accountId,
                    path: entry.path,
                    ...data,
                    // A folder with a role is one everybody uses, so it arrives
                    // on. Everything else takes the server's own answer, and a
                    // server that reports no subscription state at all says
                    // subscribed, which imapflow already resolves.
                    subscribed: role !== "none" || entry.subscribed
                }
            });
        }
    }

    if (await settleDuplicateRoles(accountId)) moved = true;

    const gone = await prisma.mailFolder.findMany({
        where: { accountId, path: { notIn: [...seen] } },
        select: { id: true }
    });
    if (gone.length > 0) {
        moved = true;
        await prisma.mailFolder.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });
    }
    return moved;
}

/** Whether what the server just listed for a folder differs from what is held
 *  for it. Only the fields a pass writes are compared; a role its owner locked
 *  is not written, so it is not compared either. */
export function folderMoved(
    held: {
        readonly delimiter: string;
        readonly name: string;
        readonly role: string;
        readonly roleFlagged: boolean;
        readonly total: number;
        readonly unread: number;
    },
    listed: {
        readonly delimiter: string;
        readonly name: string;
        readonly role?: string;
        readonly roleFlagged?: boolean;
        readonly total: number;
        readonly unread: number;
    }
): boolean {
    return (
        held.delimiter !== listed.delimiter ||
        held.name !== listed.name ||
        held.total !== listed.total ||
        held.unread !== listed.unread ||
        (listed.role !== undefined && held.role !== listed.role) ||
        (listed.roleFlagged !== undefined && held.roleFlagged !== listed.roleFlagged)
    );
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

type AccountRow = { id: string; userId: string; address: string };
type FolderRow = {
    id: string;
    path: string;
    role: string;
    uidValidity: bigint | null;
    uidNext: bigint | null;
    highestModseq: bigint | null;
    /** Whether this folder is known to store keywords - see `importantFrom`. */
    keywords: boolean;
};

const IMPORTANT = core.MAIL_IMPORTANT_KEYWORD;
const importantFrom = core.importantAfterSync;

/**
 * Bring one folder up to date on a connection somebody else already has open.
 *
 * For the moment a message lands in it. A move deletes the local row - the
 * destination decides the uid and guessing it would point at somebody else's
 * message - so until the destination is read again the message is nowhere at
 * all. Archiving something and not finding it in Archive is not a delay anybody
 * reads as a delay: it reads as the message having been lost.
 */
export async function catchUpFolder(
    client: ImapFlow,
    accountId: string,
    folderId: string,
    /** Uids a move just said it gave messages here: read again, a moment apart,
     *  until they are stored - see `settle-landing`. */
    arrived: readonly number[] = []
): Promise<void> {
    const [account, folder] = await Promise.all([
        prisma.mailAccount.findUnique({ where: { id: accountId }, select: ACCOUNT_COLUMNS }),
        prisma.mailFolder.findUnique({ where: { id: folderId } })
    ]);
    if (!account || !folder || folder.accountId !== accountId) return;
    // The window is read here too: this runs right after a move, on the
    // destination folder, and the message that was just filed is the newest
    // thing in it - so it is inside the window and its body comes down with it.
    const edge = await bodyWindowEdge(accountId);
    if (arrived.length === 0) {
        await syncFolder(client, account, folder, edge);
        return;
    }
    await readUntilLanded(arrived, async (attempt) => {
        // Again: ask the session what it holds now, and read from the cursor
        // the last read stored, not the one this started with.
        if (attempt > 0) await client.noop();
        const current =
            attempt === 0
                ? folder
                : await prisma.mailFolder.findUnique({ where: { id: folderId } });
        if (!current) return new Set(arrived);
        await syncFolder(client, account, current, edge);
        const stored = await prisma.mailMessage.findMany({
            where: { folderId, uid: { in: arrived.map((uid) => BigInt(uid)) } },
            select: { uid: true }
        });
        return new Set(stored.map((row) => Number(row.uid)));
    });
}

/** How many older messages one reach for the bottom of a list brings down. */
const OLDER_BATCH = 200;

/**
 * The next page of a folder older than anything held here, for a list scrolled
 * to its end. The sync keeps only the newest `WINDOW` of a folder; everything
 * behind that is fetched when somebody goes looking for it, as old mail - no
 * rule, junk filter or away reply runs on it. Answers whether anything came.
 */
export async function fetchOlder(accountId: string, folderId: string): Promise<boolean> {
    const running = olderRuns().get(folderId);
    if (running) return running.run;
    const run = Promise.allSettled([
        passes().get(accountId) ?? Promise.resolve(),
        folderPasses().get(folderId)?.run ?? Promise.resolve()
    ])
        .then(() => fetchOlderNow(accountId, folderId))
        .finally(() => olderRuns().delete(folderId));
    olderRuns().set(folderId, { accountId, run });
    return run;
}

/** Older-mail fetches in flight, by folder, kept apart from the account's pass
 *  so the two never store the same rows at once. */
const OLDER = Symbol.for("polaris.mail.older");

function olderRuns(): Map<string, { accountId: string; run: Promise<boolean> }> {
    const held = globalThis as {
        [OLDER]?: Map<string, { accountId: string; run: Promise<boolean> }>;
    };
    held[OLDER] ??= new Map();
    return held[OLDER];
}

/** Waits out every older-mail fetch of a mailbox, however each one ended. */
async function settleOlder(accountId: string): Promise<void> {
    const runs = [...olderRuns().values()]
        .filter((entry) => entry.accountId === accountId)
        .map((entry) => entry.run);
    if (runs.length > 0) await Promise.allSettled(runs);
}

async function fetchOlderNow(accountId: string, folderId: string): Promise<boolean> {
    const [account, folder] = await Promise.all([
        prisma.mailAccount.findUnique({ where: { id: accountId }, select: ACCOUNT_COLUMNS }),
        prisma.mailFolder.findUnique({ where: { id: folderId } })
    ]);
    if (!account || !folder || folder.accountId !== accountId) return false;
    const held = await prisma.mailMessage.findMany({
        where: { folderId },
        select: { uid: true }
    });
    const skipped = unstored.get(folderId) ?? new Set<number>();
    if (held.length + skipped.size >= folder.total) return false;

    return withImap(account, async (client) => {
        const lock = await client.getMailboxLock(folder.path, { readOnly: true });
        try {
            const mailbox = client.mailbox;
            if (!mailbox || typeof mailbox === "boolean" || mailbox.exists === 0) return false;
            // By sequence number: the held rows are roughly the newest ones, so
            // the next page sits just below them.
            const want = held.length + skipped.size + OLDER_BATCH;
            const from = Math.max(1, mailbox.exists - want + 1);
            const listed: number[] = [];
            for await (const message of client.fetch(`${from}:${mailbox.exists}`, { uid: true })) {
                listed.push(message.uid);
            }
            // Below the cursor only: what is past it has not arrived yet, and is
            // the arrivals pass's to store - with the filters run over it.
            const missing = missingFromWindow(
                listed,
                new Set([...held.map((row) => Number(row.uid)), ...skipped]),
                want,
                folder.uidNext === null ? undefined : Number(folder.uidNext)
            ).slice(0, OLDER_BATCH);
            if (missing.length === 0) return false;
            const extraHeaders = folder.role === "inbox" ? await filterHeaderNames(account.id) : [];
            const fetched = await collect(client, missing.join(","), { uid: true }, extraHeaders);
            if (fetched.length === 0) return false;
            return (await storeMessages(client, account, folder, fetched, false)) > 0;
        } finally {
            lock.release();
        }
    });
}

/**
 * The next older page of every folder a list reads from, among `accountIds` -
 * the ones named by `folderId`, or every folder of the kind `role`. Each folder
 * on its own connection, one failing leaving the others. Answers whether any of
 * them brought anything down.
 */
export async function reachForOlder(
    accountIds: readonly string[],
    narrow: { folderId: string | null; role: string | null }
): Promise<boolean> {
    if (accountIds.length === 0 || (!narrow.folderId && !narrow.role)) return false;
    const folders = await prisma.mailFolder.findMany({
        where: {
            accountId: { in: [...accountIds] },
            ...(narrow.folderId ? { id: narrow.folderId } : {}),
            ...(narrow.role ? { role: narrow.role } : {})
        },
        select: { id: true, accountId: true }
    });
    const settled = await Promise.allSettled(
        folders.map((folder) => fetchOlder(folder.accountId, folder.id))
    );
    return settled.some((result) => result.status === "fulfilled" && result.value);
}

/**
 * Whether any folder a list reads from holds less here than its server does -
 * read from the database alone, so a list can say "there is more" without
 * opening a connection. `reachForOlder` is what then goes and gets it.
 */
export async function olderOnServer(
    accountIds: readonly string[],
    narrow: { folderId: string | null; role: string | null }
): Promise<boolean> {
    if (accountIds.length === 0 || (!narrow.folderId && !narrow.role)) return false;
    const folders = await prisma.mailFolder.findMany({
        where: {
            accountId: { in: [...accountIds] },
            ...(narrow.folderId ? { id: narrow.folderId } : {}),
            ...(narrow.role ? { role: narrow.role } : {})
        },
        select: { id: true, total: true }
    });
    if (folders.length === 0) return false;
    const held = await prisma.mailMessage.groupBy({
        by: ["folderId"],
        where: { folderId: { in: folders.map((folder) => folder.id) } },
        _count: { _all: true }
    });
    const counted = new Map(held.map((row) => [row.folderId, row._count._all]));
    return folders.some(
        (folder) =>
            (counted.get(folder.id) ?? 0) + (unstored.get(folder.id)?.size ?? 0) < folder.total
    );
}

async function syncFolder(
    client: ImapFlow,
    account: AccountRow,
    folder: FolderRow,
    /** Where the body window ends for this mailbox, forwarded to `warmBodies`. */
    edge: Date | null
): Promise<boolean> {
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
        const mailbox = client.mailbox;
        if (!mailbox || typeof mailbox === "boolean") return false;

        // The one thing that silently corrupts a mail cache. A server may reissue
        // uids from one after a restore, and every uid held here would then point
        // at a different message. The only correct answer is to forget the lot.
        const validityMoved =
            folder.uidValidity !== null && folder.uidValidity !== BigInt(mailbox.uidValidity);
        if (validityMoved) {
            await prisma.mailMessage.deleteMany({ where: { folderId: folder.id } });
            unstored.delete(folder.id);
            forgetRemoved(folder.id);
        }

        const known = validityMoved ? null : folder.uidNext;
        // Read before the fetch: the mailbox's count moves under a pass, and the
        // cursor may only reach what this pass actually stored (`nextCursor`).
        const seenNext = mailbox.uidNext;
        // The inbox is where filters run, so it also fetches the headers they
        // look at - a header nobody stored is a filter that never matches.
        const extraHeaders = folder.role === "inbox" ? await filterHeaderNames(account.id) : [];
        const arrived = known
            ? await fetchSince(client, known, extraHeaders)
            : await fetchNewest(client, mailbox.exists, extraHeaders);
        // `known` is null on a folder's first sync and after its uids were
        // reissued: what that stores arrived long ago, so it is never "live".
        if (arrived.length > 0)
            await storeMessages(client, account, folder, arrived, true, known !== null);
        const cursor = nextCursor(
            seenNext,
            arrived.map((message) => message.uid)
        );

        // What has arrived, and a few of whatever is still only a headline.
        let moved = validityMoved || arrived.length > 0;
        if ((await warmBodies(client, account, folder, edge)) > 0) moved = true;

        if (!validityMoved) {
            const flagged = await reconcileFlags(client, folder, mailbox.highestModseq ?? null);
            const dropped = await reconcileDeletions(client, folder);
            const refilled = await refillWindow(
                client,
                account,
                folder,
                mailbox.exists,
                extraHeaders,
                cursor
            );
            if (flagged + dropped + refilled > 0) moved = true;
        }

        await prisma.mailFolder.update({
            where: { id: folder.id },
            data: {
                uidValidity: BigInt(mailbox.uidValidity),
                uidNext: BigInt(cursor),
                highestModseq: mailbox.highestModseq ?? null,
                total: mailbox.exists,
                lastSyncAt: new Date()
            }
        });
        return moved;
    } finally {
        lock.release();
    }
}

/** What one fetch answers with, before it becomes a row. */
interface Fetched {
    uid: number;
    flags: Set<string>;
    envelope: MessageEnvelopeObject | undefined;
    internalDate: Date | undefined;
    size: number;
    structure: ReturnType<typeof readShape>;
    headers: Record<string, string>;
}

const QUERY = {
    uid: true,
    flags: true,
    envelope: true,
    internalDate: true,
    size: true,
    bodyStructure: true,
    // The handful of headers a client acts on. Asking for all of them would
    // double what an envelope costs for a hundred lines nothing reads.
    headers: [
        "references",
        "list-id",
        "list-unsubscribe",
        "list-unsubscribe-post",
        // Where a reply to all goes on a mailing list - see `answer-headers`.
        "list-post",
        "mail-followup-to",
        "disposition-notification-to",
        "return-receipt-to",
        "authentication-results",
        "auto-submitted",
        "precedence",
        // What a forward stamps on its copy. Fetched because it is the only way
        // a message that has been round once can be recognized on the way back
        // in - without it the loop guard in `rules.ts` reads a header nothing
        // ever stored, and two mailboxes pointed at each other fill both
        // servers overnight.
        "x-polaris-forwarded",
        "x-mailer",
        "user-agent"
    ]
};

async function collect(
    client: ImapFlow,
    range: string,
    options: { uid: boolean },
    /** Headers this mailbox's filters look at, beyond the ones always fetched. */
    extraHeaders: readonly string[] = []
): Promise<Fetched[]> {
    const out: Fetched[] = [];
    const extra = extraHeaders.filter((name) => !QUERY.headers.includes(name));
    const query = extra.length > 0 ? { ...QUERY, headers: [...QUERY.headers, ...extra] } : QUERY;
    for await (const message of client.fetch(range, query, options)) {
        out.push({
            uid: message.uid,
            flags: message.flags ?? new Set<string>(),
            envelope: message.envelope,
            internalDate:
                message.internalDate instanceof Date
                    ? message.internalDate
                    : message.internalDate
                      ? new Date(message.internalDate)
                      : undefined,
            size: message.size ?? 0,
            structure: readShape(message.bodyStructure),
            headers: parseHeaders(message.headers)
        });
    }
    return out;
}

/** Everything that has arrived since the uid this folder was last read to. */
function fetchSince(
    client: ImapFlow,
    uidNext: bigint,
    extraHeaders: readonly string[]
): Promise<Fetched[]> {
    // `N:*` always includes the newest message, even when N is past every uid
    // the folder has (RFC 3501 6.4.8), so a pass with nothing new read the newest
    // message again and wrote its row again - every pass, and the newest message
    // is the one most often deleted. Only what is at or past the cursor arrived.
    const since = Number(uidNext);
    return collect(client, `${uidNext}:*`, { uid: true }, extraHeaders).then((fetched) =>
        fetched.filter((message) => message.uid >= since)
    );
}

/** The newest page of a folder nobody has read yet, by sequence number, because
 *  uids are not contiguous and counting back from the newest one would ask for
 *  a range that is mostly gaps. */
function fetchNewest(
    client: ImapFlow,
    exists: number,
    extraHeaders: readonly string[]
): Promise<Fetched[]> {
    if (exists === 0) return Promise.resolve([]);
    const from = Math.max(1, exists - WINDOW + 1);
    return collect(client, `${from}:${exists}`, { uid: false }, extraHeaders);
}

/** Headers as a flat map, lowercased. Repeated ones are joined, which is what
 *  References needs and what the rest are never sent as. */
function parseHeaders(raw: Buffer | undefined): Record<string, string> {
    if (!raw) return {};
    const out: Record<string, string> = {};
    let name = "";
    for (const line of raw.toString("utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (/^\s/.test(line) && name) {
            out[name] = `${out[name] ?? ""} ${line.trim()}`;
            continue;
        }
        const at = line.indexOf(":");
        if (at === -1) continue;
        name = line.slice(0, at).trim().toLowerCase();
        const value = line.slice(at + 1).trim();
        out[name] = out[name] ? `${out[name]} ${value}` : value;
    }
    return out;
}

function addresses(entries: MessageAddressObject[] | undefined): core.MailAddress[] {
    return (entries ?? [])
        .filter((entry) => entry.address)
        .map((entry) => ({ name: entry.name ?? "", address: (entry.address ?? "").toLowerCase() }));
}

/**
 * Write a page of messages, thread them, and let the rules at the new ones.
 *
 * Snippets are fetched in a second pass grouped by which part holds the text,
 * because the part number differs between messages and a fetch names one key for
 * the whole range. In practice there are two or three distinct keys in any page,
 * so it is two or three commands rather than one per message.
 */
async function storeMessages(
    client: ImapFlow,
    account: AccountRow,
    folder: FolderRow,
    fetched: readonly Fetched[],
    /** False for mail put back into the window (`refillWindow`): it is not
     *  arriving, so no rule, junk filter or away reply may act on it. */
    arrivals = true,
    /** True only when the folder already had a cursor before this pass, so
     *  what it stores is mail that arrived since (see `isLiveArrival`). */
    hadCursor = false
): Promise<number> {
    // A uid Polaris moved or deleted out of this folder while the pass was
    // reading it is gone for good - uids are never reused - however stale this
    // session's view of the folder is. See `removed-uids`.
    fetched = withoutRemoved(folder.id, fetched);
    if (fetched.length === 0) return 0;
    const snippets = await fetchSnippets(client, fetched);
    /** What the junk filter said to file, gathered rather than acted on one at a
     *  time: filing opens a connection, and this function is already inside one. */
    const judged: string[] = [];
    let stored = 0;
    /** Asked once a page: nobody listening is the common case, and costs one read. */
    const toAutomations =
        arrivals &&
        folder.role === "inbox" &&
        // Loaded when it runs: the automations engine pulls in session and auth.
        (await import("@/lib/automations/app-events")
            .then(({ anyListening }) => anyListening("mail.received"))
            .catch(() => false));
    /** When each of these went into the trash, for the auto-empty. */
    const trashedAt = folder.role === "trash" ? await trashMoments(account.id, fetched) : null;

    for (const message of fetched) {
        const envelope = message.envelope;
        const from = addresses(envelope?.from);
        const to = addresses(envelope?.to);
        const cc = addresses(envelope?.cc);
        const references = (message.headers.references ?? "")
            .split(/\s+/)
            .map(core.bareMessageId)
            .filter(Boolean);
        const sentAt = envelope?.date ?? message.internalDate ?? new Date();
        const shape = {
            messageId: core.bareMessageId(envelope?.messageId ?? ""),
            inReplyTo: core.bareMessageId(envelope?.inReplyTo ?? ""),
            references,
            subject: envelope?.subject ?? "",
            from,
            to,
            cc,
            listId: message.headers["list-id"] ?? "",
            sentAt
        } satisfies core.MailEnvelope;

        // Polaris' own copy of an unsent draft, left in Drafts for other clients.
        // The draft itself is already here, in the Drafts screen; filed as a
        // message it would join the conversation it answers and show up there
        // as if it had been sent.
        if (core.isPolarisDraftMessageId(shape.messageId)) {
            const skipped = unstored.get(folder.id) ?? new Set<number>();
            skipped.add(message.uid);
            unstored.set(folder.id, skipped);
            continue;
        }
        // Asked again here, not only at the top: the page was filtered before
        // the previews were read, and a move or delete can have landed since.
        if (isRemoved(folder.id, message.uid)) continue;
        stored += 1;

        const threadId = await threadFor(account.id, shape);
        const snippet = core.snippetFrom(snippets.get(message.uid) ?? "");
        // Which tab it sits under. Decided from what is already on the row - no
        // body is fetched for it - and written on every pass, so a mailbox that
        // resyncs gets the current reading rather than the one that was current
        // when it first arrived.
        const category = core.categoriseMail({
            subject: shape.subject,
            snippet,
            fromAddress: from[0]?.address ?? "",
            fromName: from[0]?.name ?? "",
            headers: message.headers
        });

        const row = await prisma.mailMessage.upsert({
            where: { folderId_uid: { folderId: folder.id, uid: BigInt(message.uid) } },
            update: {
                seen: message.flags.has("\\Seen"),
                flagged: message.flags.has("\\Flagged"),
                answered: message.flags.has("\\Answered"),
                deleted: message.flags.has("\\Deleted"),
                // Only where the server's answer is one: see `importantFrom`.
                ...(folder.keywords || message.flags.has(IMPORTANT)
                    ? { important: message.flags.has(IMPORTANT) }
                    : {}),
                // Rewritten, not left as it was found. A row stored before the
                // decoder existed holds an escape sequence everywhere somebody
                // put an accent, and a resync is the one moment the good line
                // can replace it for good.
                snippet,
                reaction: message.structure.reaction ? core.mailReactionFrom(snippet) : "",
                category,
                categoryVersion: core.MAIL_CATEGORY_VERSION
            },
            create: {
                accountId: account.id,
                folderId: folder.id,
                threadId,
                uid: BigInt(message.uid),
                messageId: shape.messageId,
                inReplyTo: shape.inReplyTo,
                references,
                listId: shape.listId,
                subject: shape.subject,
                fromJson: asJson(from),
                toJson: asJson(to),
                ccJson: asJson(cc),
                replyToJson: asJson(addresses(envelope?.replyTo)),
                snippet,
                reaction: message.structure.reaction ? core.mailReactionFrom(snippet) : "",
                category,
                categoryVersion: core.MAIL_CATEGORY_VERSION,
                sentAt,
                receivedAt: message.internalDate ?? sentAt,
                size: message.size,
                seen: message.flags.has("\\Seen"),
                flagged: message.flags.has("\\Flagged"),
                answered: message.flags.has("\\Answered"),
                draft: message.flags.has("\\Draft"),
                deleted: message.flags.has("\\Deleted"),
                important: message.flags.has(IMPORTANT),
                ...(trashedAt ? { trashedAt: trashedAt.get(shape.messageId) ?? new Date() } : {}),
                hasAttachments: message.structure.hasAttachments,
                wantsReceipt: Boolean(
                    message.headers["disposition-notification-to"] ??
                    message.headers["return-receipt-to"]
                ),
                headers: message.headers,
                attachments: {
                    create: message.structure.attachments.map((part) => ({
                        part: part.part,
                        name: part.name,
                        contentType: part.contentType,
                        size: BigInt(part.size),
                        contentId: part.contentId,
                        inline: part.inline
                    }))
                }
            },
            select: { id: true, createdAt: true, updatedAt: true }
        });
        // And once more after the write, for a delete that removed the row while
        // it was being written: that row is this pass putting it back, and it
        // goes before anything is announced or any rule sees it.
        if (isRemoved(folder.id, message.uid)) {
            await prisma.mailMessage.deleteMany({ where: { id: row.id } });
            continue;
        }

        // Only what is new gets the rules and the contact collection run over it:
        // a folder resynced from scratch must not re-file a year of mail or
        // re-count everybody in it.
        const isNew = row.createdAt.getTime() === row.updatedAt.getTime();
        if (isNew && arrivals) {
            await rememberContacts(account.id, folder.role, { from, to, cc });
            // What this sender says about getting off their list, noted as the
            // mail arrives. Not for the folders holding what this person wrote:
            // the sender there is themselves, and a mailbox is not subscribed to
            // its own outgoing mail.
            if (folder.role !== "sent" && folder.role !== "drafts") {
                await recordSubscription(account.id, {
                    from,
                    headers: message.headers,
                    listId: shape.listId,
                    at: sentAt,
                    counts: true
                });
            }
            if (folder.role === "inbox") {
                const filtered = await applyRulesToMessage(
                    account.id,
                    row.id,
                    snippets.get(message.uid) ?? ""
                );
                // A filter that said "never send this to spam" is the owner's
                // word on it, so the junk filter does not get a second one.
                const neverSpam = filtered.actions.some((step) => step.kind === "never-spam");
                // After the rules and before the away reply. After, because a
                // rule is a decision its owner made and a second opinion about
                // it would at best agree - and a message a rule has already
                // filed is no longer in the inbox to judge. Before, because
                // answering junk with an out-of-office is how a mailbox tells a
                // sender that the address is real.
                // With the part that was already read for the preview: the
                // filter's links and its account wording are in the body, and a
                // row has no body until somebody opens the message.
                const live = isLiveArrival({
                    hadCursor,
                    seen: message.flags.has("\\Seen"),
                    receivedAt: message.internalDate ?? null,
                    importing: importingNow(account.id)
                });
                if (
                    !neverSpam &&
                    (await judgeArrival(account.id, row.id, snippets.get(message.uid) ?? "", live))
                )
                    judged.push(row.id);
                // The away reply reads the folder itself, so a message about to
                // be filed as junk is still in the inbox here - it is filed at
                // the end of the pass. Answering junk with an out-of-office is
                // how a mailbox confirms to a sender that the address is real,
                // so the two are ordered rather than left to chance.
                else {
                    await replyIfAway(account.id, row.id);
                    // Junk starts no automation, for the reason it gets no away reply.
                    if (toAutomations)
                        await (
                            await import("@/lib/automations/mail-events")
                        ).announceMail({
                            messageId: row.id,
                            account,
                            from,
                            subject: shape.subject,
                            snippet
                        });
                }
            }
        }
    }

    if (stored === 0) return 0;

    // One connection for the whole page, after the loop rather than inside it.
    await fileJudgedJunk(account.userId, judged);

    // A message arriving with the keyword on it is the server saying it keeps
    // keywords in this folder, so its silence about one is an answer from now on.
    if (!folder.keywords && fetched.some((message) => message.flags.has(IMPORTANT))) {
        await learnKeywords(folder.id);
    }

    await refreshThreads(account.id);
    publishMail({
        accountId: account.id,
        kind: "messages",
        actorId: account.userId,
        folderId: folder.id
    });
    return stored;
}

/** How much of a plain part is read for its preview. A plain part starts with
 *  its words, so the first few kilobytes are always enough. */
const TEXT_PREVIEW_BYTES = 4096;

/**
 * How much of an HTML part is read when the plain one said nothing.
 *
 * An HTML part does not start with its words: it starts with a `<head>`, and a
 * marketing template's head is a stylesheet. One lender's approval notice has
 * 13.6 KB of it before `<body>`, so the 4 KB slice a plain part gets was all
 * CSS, the preview came out empty, and with no preview the categorizer had only
 * the subject to go on. Only messages whose plain part was silent pay for this.
 */
const HTML_PREVIEW_BYTES = 65536;

/** How old a trash note may be and still date the row it belongs to. */
const TRASH_NOTE_TRUST_MS = 24 * 60 * 60 * 1000;

/**
 * When each of these messages entered the trash, by Message-Id: the note a move
 * into the trash wrote (`MailTrashOrigin`) where there is one. A message put in
 * the trash by another client has none and counts from the moment it is first
 * seen here, the direction in which the auto-empty waits rather than destroys.
 *
 * A note is believed only while it is young. The row normally lands seconds
 * after the move; an old note can belong to an earlier trip to the trash - put
 * back from a phone, which leaves the note behind, and binned again weeks later
 * - and dating the new trip from the old one would destroy it early.
 */
async function trashMoments(
    accountId: string,
    fetched: readonly Fetched[]
): Promise<Map<string, Date>> {
    const ids = [
        ...new Set(fetched.map((message) => core.bareMessageId(message.envelope?.messageId ?? "")))
    ].filter(Boolean);
    if (ids.length === 0) return new Map();
    const notes = await prisma.mailTrashOrigin.findMany({
        where: {
            accountId,
            messageId: { in: ids },
            at: { gte: new Date(Date.now() - TRASH_NOTE_TRUST_MS) }
        },
        select: { messageId: true, at: true }
    });
    return new Map(notes.map((note) => [note.messageId, note.at]));
}

/** The first few kilobytes of each message's text part, for the line under the
 *  subject. A message with no text part gets none, which is what a picture-only
 *  newsletter is. */
async function fetchSnippets(
    client: ImapFlow,
    fetched: readonly Fetched[]
): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    await readParts(
        client,
        fetched,
        out,
        (shape) => shape.textPart || shape.htmlPart,
        TEXT_PREVIEW_BYTES
    );
    // A plain part with nothing in it is not a message with nothing in it.
    //
    // Plenty of senders put their words in the HTML half and leave the plain one
    // as indentation - a run of spaces, base64-encoded, which is exactly what one
    // bank's payment reminders carry. Reading only the plain part left those rows
    // blank while every other client showed a line, because every other client
    // falls back the same way.
    const silent = fetched.filter(
        (message) => !core.snippetFrom(out.get(message.uid) ?? "") && message.structure.htmlPart
    );
    if (silent.length > 0) {
        await readParts(client, silent, out, (shape) => shape.htmlPart, HTML_PREVIEW_BYTES);
    }
    return out;
}

/* -------------------------------------------------------------------------- */
/* Bodies                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Which folders are worth holding whole messages for.
 *
 * What somebody reads: the inbox, whatever they have filed into folders of their
 * own, the archive, and Sent - the replies are half of every conversation on
 * screen, and a body that is not held is one the search cannot find a word of
 * (a search for something somebody wrote in their own reply came back empty).
 * Not Spam or Trash, which are read once if ever; and never Gmail's "All Mail",
 * which is a second copy of every message in the account and would double the
 * disk this costs. Anything left out still opens exactly as it did before - the
 * body is fetched then, and kept from then on.
 */
const BODY_ROLES: ReadonlySet<string> = new Set(["inbox", "archive", "none", "sent"]);

/**
 * The size of message worth storing whole, and the ceiling on one part.
 *
 * Half a megabyte of message is an enormous amount of writing; past it what is
 * big is the attachments, which are never stored here and are streamed from the
 * server when somebody asks for one. The part ceiling is only a guard - a
 * message under the first limit cannot have a part over the second - so nothing
 * is ever silently stored truncated.
 *
 * Lower than what `loadBody` will fetch, and deliberately: this is a guess about
 * what somebody is going to open, and the handful of enormous messages in a
 * mailbox are the ones that cost the most to guess wrong about. Opening one is
 * not a guess, so it has no ceiling at all - it is fetched whole and held.
 */
const BODY_MAX_MESSAGE_BYTES = 512_000;
const BODY_MAX_PART_BYTES = 2_000_000;

/**
 * How many of a mailbox's newest messages are held whole, right now.
 *
 * Set from `/admin/retention`, because it is the number that decides the disk
 * and an operator watching one fill has no other way to act on it. The env var
 * is the fallback rather than the answer: it only applies until somebody sets
 * the value, so an install that never edited its `.env` - which is nearly all of
 * them - still gets a bounded cache. See `core.mailBodyKeep` for what the window
 * means and why it has a ceiling.
 *
 * Read once per pass, alongside the edge it decides; see `bodyWindowEdge`.
 */
async function bodiesKept(): Promise<number> {
    const stored = await getSetting(core.MAIL_BODY_KEEP_KEY);
    return core.mailBodyKeep(stored ?? process.env.POLARIS_MAIL_BODY_KEEP ?? null);
}

/**
 * How many are brought down in one pass over one folder.
 *
 * A pass happens every few minutes, so this is the rate a backlog is worked
 * through at rather than a limit on what is kept: a mailbox connected today has
 * its newest few hundred messages held within the hour, newest first, and new
 * mail is always in the first batch because it is the newest thing there is.
 * Bounded because a first sync on twenty folders must not turn into a thousand
 * body fetches before the rail has finished drawing.
 */
const BODIES_PER_PASS = 30;

/**
 * The same, on the fast pass a watching tab drives.
 *
 * That pass runs every twenty seconds rather than every five minutes, and
 * leaving the number alone made having Mail open cost fifteen times the fetches
 * - thousands an hour against somebody else's server, which is how an account
 * gets rate limited for the sin of being read. The backlog is not urgent and is
 * drained by the scheduled passes; what is urgent is the mail that just arrived,
 * and that is always in the first few rows because the query is newest first.
 */
const BODIES_PER_WATCHED_PASS = 5;

/**
 * The date the body window ends at, or null while the mailbox is smaller than
 * the window and everything in it is worth holding.
 *
 * One indexed read: `@@index([accountId, sentAt])` puts the messages in order
 * and the offset lands on the oldest one still inside. Read once per pass rather
 * than per folder - it is a property of the mailbox, and twenty folders would
 * otherwise be twenty identical reads for one answer.
 *
 * A window of zero is the operator saying to hold nothing ahead of time. The
 * edge is then "now", which leaves nothing for `warmBodies` to fetch and hands
 * `pruneBodies` everything - and a message still opens, and is still held from
 * then until the next pass lets it go.
 */
async function bodyWindowEdge(accountId: string): Promise<Date | null> {
    const kept = await bodiesKept();
    if (kept === 0) return new Date();
    const [edge] = await prisma.mailMessage.findMany({
        where: { accountId },
        orderBy: { sentAt: "desc" },
        skip: kept - 1,
        take: 1,
        select: { sentAt: true }
    });
    return edge?.sentAt ?? null;
}

/**
 * Let go of the bodies that have fallen out of the window.
 *
 * Safe by construction, which is the whole reason this can be done at all: the
 * message is on the server and this row is a copy of it. `loadBody` brings the
 * copy back the moment somebody opens it, so what eviction costs is one round
 * trip on a message nobody has looked at in months.
 *
 * Starred and pinned messages are kept whatever their age. Age is a good guess
 * at what nobody will open again and a bad one about the old thread somebody
 * marked precisely so they could come back to it - and a mark is the one signal
 * here that came from a person rather than from a clock.
 *
 * Runs on the pass rather than on a sweep of its own: the window is only ever
 * exceeded by what the pass just added, the account is already in hand, and a
 * mailbox that has stopped syncing has also stopped growing.
 */
async function pruneBodies(accountId: string, edge: Date): Promise<void> {
    await prisma.mailMessage.updateMany({
        where: {
            accountId,
            sentAt: { lt: edge },
            flagged: false,
            pinned: false,
            OR: [{ bodyText: { not: null } }, { bodyHtml: { not: null } }]
        },
        data: { bodyText: null, bodyHtml: null }
    });
}

/** What a body fetch needs to know about a message, which is only where its
 *  halves are. */
interface BodyOwner {
    readonly uid: number;
    readonly structure: MessageShape;
}

/**
 * Bring down the messages of this folder that are still only a headline.
 *
 * This is what every other mail client does when mail arrives, and not doing it
 * is why Polaris felt slower to open a message than a webmail: a row with no
 * body is a whole IMAP session - connect, authenticate, select, fetch, log out -
 * standing between the click and the words, and on a large provider that is
 * seconds. The hover prefetch covers somebody who points before they press;
 * this covers everybody else, and the mail that arrives while nobody is looking.
 *
 * Newest first, because that is the order mail is read in, and only inside the
 * window - see `BODIES_KEPT`. Failures are silent and cost nothing: the message
 * opens the way it always did.
 */
async function warmBodies(
    client: ImapFlow,
    account: AccountRow,
    folder: FolderRow,
    /** The oldest message worth holding whole, or null while the whole mailbox
     *  fits inside the window. */
    edge: Date | null
): Promise<number> {
    if (!BODY_ROLES.has(folder.role)) return 0;
    const waiting = await prisma.mailMessage.findMany({
        where: {
            folderId: folder.id,
            bodyText: null,
            bodyHtml: null,
            size: { lte: BODY_MAX_MESSAGE_BYTES },
            // Outside the window there is nothing to fetch: a body brought down
            // here would be dropped again by `pruneBodies` on this same pass,
            // which is a round trip spent to write something and then unwrite
            // it. Without this the query walks backwards through the whole
            // mailbox, thirty at a time, for ever.
            ...(edge ? { sentAt: { gte: edge } } : {})
        },
        orderBy: { sentAt: "desc" },
        take: watchedReaders().has(account.userId) ? BODIES_PER_WATCHED_PASS : BODIES_PER_PASS,
        select: {
            id: true,
            uid: true,
            listId: true,
            sentAt: true,
            fromJson: true,
            headers: true
        }
    });
    if (waiting.length === 0) return 0;

    const uids = waiting.map((message) => Number(message.uid));
    const owners: BodyOwner[] = [];
    try {
        for await (const one of client.fetch(
            uids,
            { uid: true, bodyStructure: true },
            { uid: true }
        )) {
            owners.push({ uid: one.uid, structure: readShape(one.bodyStructure) });
        }
    } catch {
        // A server that will not describe these messages will be asked again on
        // the next pass, and they open the old way in the meantime.
        return 0;
    }
    if (owners.length === 0) return 0;
    let warmed = 0;

    const text = new Map<number, string>();
    const html = new Map<number, string>();
    await readParts(client, owners, text, (shape) => shape.textPart, BODY_MAX_PART_BYTES);
    await readParts(client, owners, html, (shape) => shape.htmlPart, BODY_MAX_PART_BYTES);

    for (const message of waiting) {
        const uid = Number(message.uid);
        const body = { text: text.get(uid) ?? "", html: html.get(uid) ?? "" };
        // Its files, from the shape just fetched for the body - see
        // `reconcileAttachments`. Before the check below, because a message that
        // is only a file has no body to come back and still has a file to list.
        const owner = owners.find((one) => one.uid === uid);
        if (owner) {
            await reconcileAttachments(message.id, owner.structure, body.html).catch(() => false);
        }
        // Nothing came back for it: left alone rather than written as empty,
        // which would be a message that opens blank for ever.
        if (!body.text && !body.html) continue;
        await prisma.mailMessage.update({
            where: { id: message.id },
            data: { bodyText: body.text, bodyHtml: body.html }
        });
        warmed += 1;
        // The one moment a message's footer can be read - the same registration
        // opening one used to do, now that opening one usually finds the body
        // already here. Plenty of mail that is unmistakably a mailing list
        // publishes no `List-Unsubscribe` header and its only way out is a link
        // in a sentence.
        await recordSubscription(account.id, {
            from: addressesFrom(message.fromJson),
            headers: (message.headers as Record<string, string> | null) ?? null,
            html: body.html,
            text: body.text,
            listId: message.listId,
            at: message.sentAt,
            counts: false
        }).catch(() => undefined);
    }
    return warmed;
}

/**
 * One pass over whichever half of a message is being read.
 *
 * Grouped by part key rather than asked for one message at a time: a mailbox
 * fetches in pages of dozens, and they nearly all keep their text in the same
 * place, so this is two or three commands instead of fifty.
 */
async function readParts(
    client: ImapFlow,
    fetched: readonly BodyOwner[],
    out: Map<number, string>,
    /** Which half of the message this pass wants. A function rather than a name
     *  because the answer differs: a preview falls back to the HTML when the
     *  plain part is silent, and a stored body must not - a body written into
     *  both columns from one part is a message that reads twice. */
    pick: (shape: MessageShape) => string,
    maxLength: number
): Promise<void> {
    const byPart = new Map<string, number[]>();
    for (const message of fetched) {
        const key = pick(message.structure);
        if (!key) continue;
        const held = byPart.get(key);
        if (held) held.push(message.uid);
        else byPart.set(key, [message.uid]);
    }

    for (const [key, uids] of byPart) {
        try {
            for await (const message of client.fetch(
                uids,
                { uid: true, bodyParts: [{ key, maxLength }] },
                { uid: true }
            )) {
                const bytes =
                    message.bodyParts?.get(key.toLowerCase()) ?? message.bodyParts?.get(key);
                if (!bytes) continue;
                const shape = fetched.find((one) => one.uid === message.uid)?.structure;
                const html = shape?.htmlPart === key;
                // Decoded, not read as bytes. A part is wrapped in
                // quoted-printable or base64 for the journey and carries its own
                // character set, and skipping either is what put `Mar=C3=ADa`
                // and `=20` in every preview line in the list.
                const coding = html ? shape?.htmlCoding : shape?.textCoding;
                const decoded = decodePart(bytes, {
                    encoding: coding?.encoding,
                    charset: coding?.charset
                });
                // A plain part sent `format=flowed` arrives cut into
                // 72-character pieces, and joining them back is the difference
                // between a paragraph and a wall of ragged lines.
                const text = coding?.flowed ? unflow(decoded) : decoded;
                // Handed over as it arrived, markup and all: the preview
                // function undoes the encoding, the tags and the padding in one
                // place, so the list and a repaired old row read alike.
                out.set(message.uid, text);
            }
        } catch {
            // A snippet is a nicety. A server that will not answer for one part
            // must not cost the page it belongs to.
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Threading                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The conversation this message joins, made if there is not one yet.
 *
 * Candidates are narrowed in the database rather than walked in memory: the id
 * match is a lookup of the ids this message names, and the subject match is one
 * query for the same key inside the window. A mailbox with forty thousand
 * conversations in it cannot be a scan.
 */
async function threadFor(accountId: string, envelope: core.MailEnvelope): Promise<string> {
    const ids = core.conversationIds(envelope);
    if (ids.length > 0) {
        const related = await prisma.mailMessage.findFirst({
            where: { accountId, messageId: { in: [...ids] } },
            select: { threadId: true },
            orderBy: { sentAt: "asc" }
        });
        if (related) return related.threadId;
        // A reply that arrived before the message it answers: somebody else's
        // message names this one, so they are the same conversation.
        const answered = await prisma.mailMessage.findFirst({
            where: { accountId, inReplyTo: envelope.messageId },
            select: { threadId: true }
        });
        if (answered) return answered.threadId;
    }

    const key = core.subjectThreadKey(envelope);
    if (key) {
        const since = new Date(envelope.sentAt.getTime() - core.SUBJECT_THREAD_WINDOW_MS);
        const until = new Date(envelope.sentAt.getTime() + core.SUBJECT_THREAD_WINDOW_MS);
        const nearby = await prisma.mailThread.findFirst({
            where: { accountId, subjectKey: key, lastMessageAt: { gte: since, lte: until } },
            select: { id: true },
            orderBy: { lastMessageAt: "desc" }
        });
        if (nearby) return nearby.id;
    }

    const created = await prisma.mailThread.create({
        data: {
            accountId,
            subjectKey: key,
            subject: envelope.subject,
            participants: asJson(core.dedupeAddresses([...envelope.from, ...envelope.to])),
            lastMessageAt: envelope.sentAt,
            firstMessageAt: envelope.sentAt
        },
        select: { id: true }
    });
    return created.id;
}

/** The largest number the size column holds. Nothing real reaches it; a
 *  conversation that did would otherwise fail the whole recount. */
const MAX_THREAD_SIZE = 2_147_483_647;

/** How many conversations one recount reads in each of its two halves. */
const REFRESH_BATCH = 500;

/** What a recount reads of a conversation and may rewrite. */
const THREAD_SUMMARY = {
    id: true,
    subject: true,
    participants: true,
    messageCount: true,
    unreadCount: true,
    starred: true,
    important: true,
    hasAttachments: true,
    size: true,
    snippet: true,
    firstMessageAt: true,
    lastMessageAt: true
} as const;

/**
 * Bring every conversation's summary back in line with the messages in it.
 *
 * Held rather than computed on read because the list draws all of it for every
 * row - who is in it, how many, how many unread, whether anything is attached -
 * and a list of fifty conversations would otherwise be fifty aggregate queries.
 * Run once at the end of a page rather than per message, so a page of thirty
 * replies to one conversation costs one recount.
 *
 * Two halves: the newest conversations by what they hold, and every other one
 * whose counts or newest date no longer match its messages (`driftedThreadIds`).
 * The first half alone missed the case that matters most - a reply arriving in a
 * conversation older than the newest five hundred. Its row still held the old
 * date, so it was never among the newest, so it was never recounted: the inbox
 * counted the unread message while the list drew the conversation as read, weeks
 * down the page, and Mail said "Inbox 1" over a list with nothing new in it.
 */
export async function refreshThreads(accountId: string): Promise<void> {
    // A handful of reads and the writes that change something, rather than a
    // read and a write per conversation: this runs after every page a sync
    // stores, and one at a time it was a thousand round trips for a mailbox of
    // five hundred conversations, nearly all of them rewriting what they held.
    const newest = await prisma.mailThread.findMany({
        where: { accountId },
        select: THREAD_SUMMARY,
        orderBy: { lastMessageAt: "desc" },
        take: REFRESH_BATCH
    });
    if (newest.length === 0) return;
    // Fewer than a batch is every conversation the mailbox has: nothing is left
    // outside the first half to drift.
    const drifted =
        newest.length < REFRESH_BATCH
            ? []
            : await driftedThreadIds(accountId, new Set(newest.map((thread) => thread.id)));
    const threads =
        drifted.length === 0
            ? newest
            : [
                  ...newest,
                  ...(await prisma.mailThread.findMany({
                      where: { id: { in: drifted } },
                      select: THREAD_SUMMARY
                  }))
              ];
    const rows = await prisma.mailMessage.findMany({
        where: { threadId: { in: threads.map((thread) => thread.id) } },
        select: {
            threadId: true,
            seen: true,
            flagged: true,
            important: true,
            sentAt: true,
            snippet: true,
            subject: true,
            fromJson: true,
            toJson: true,
            hasAttachments: true,
            size: true
        },
        orderBy: { sentAt: "asc" }
    });
    const byThread = new Map<string, typeof rows>();
    for (const row of rows) {
        if (!row.threadId) continue;
        const list = byThread.get(row.threadId) ?? [];
        list.push(row);
        byThread.set(row.threadId, list);
    }

    const empty: string[] = [];
    for (const thread of threads) {
        const messages = byThread.get(thread.id) ?? [];
        const newest = messages.at(-1);
        const oldest = messages[0];
        if (!newest || !oldest) {
            empty.push(thread.id);
            continue;
        }
        const participants = core.dedupeAddresses(
            messages.flatMap((message) => [
                ...addressesFrom(message.fromJson),
                ...addressesFrom(message.toJson)
            ])
        );
        const next = {
            subject: oldest.subject,
            messageCount: messages.length,
            unreadCount: messages.filter((message) => !message.seen).length,
            starred: messages.some((message) => message.flagged),
            important: messages.some((message) => message.important),
            hasAttachments: messages.some((message) => message.hasAttachments),
            // What the server said each message weighs, added up. A message
            // whose size the server never gave counts as nothing, which is
            // the honest answer: nought is what is known about it.
            size: Math.min(
                messages.reduce((total, message) => total + message.size, 0),
                MAX_THREAD_SIZE
            ),
            snippet: newest.snippet,
            firstMessageAt: oldest.sentAt,
            lastMessageAt: newest.sentAt
        };
        const unchanged =
            JSON.stringify(thread.participants) === JSON.stringify(participants) &&
            (Object.keys(next) as (keyof typeof next)[]).every((key) => {
                const before = thread[key];
                const after = next[key];
                return before instanceof Date && after instanceof Date
                    ? before.getTime() === after.getTime()
                    : before === after;
            });
        if (unchanged) continue;
        await prisma.mailThread.update({
            where: { id: thread.id },
            data: { ...next, participants: asJson(participants) }
        });
    }
    if (empty.length > 0)
        await prisma.mailThread.deleteMany({ where: { id: { in: empty } } }).catch(() => undefined);
}

/**
 * The conversations outside `skip` whose held counts or newest date disagree
 * with the messages actually in them, newest first and at most one batch, so a
 * mailbox with a long backlog of them converges over a few passes instead of
 * reading every message it holds in one.
 *
 * Three aggregate reads, each one row per conversation: what the row says, how
 * many messages and the newest of them, and how many are unread. A conversation
 * no message points at any more is drifted too, and the recount deletes it.
 */
async function driftedThreadIds(accountId: string, skip: ReadonlySet<string>): Promise<string[]> {
    const held = await prisma.mailThread.findMany({
        where: { accountId },
        select: { id: true, messageCount: true, unreadCount: true, lastMessageAt: true }
    });
    const others = held.filter((thread) => !skip.has(thread.id));
    if (others.length === 0) return [];
    const totals = await prisma.mailMessage.groupBy({
        by: ["threadId"],
        where: { accountId },
        _count: { _all: true },
        _max: { sentAt: true }
    });
    const unread = await prisma.mailMessage.groupBy({
        by: ["threadId"],
        where: { accountId, seen: false },
        _count: { _all: true }
    });
    const totalOf = new Map(totals.map((row) => [row.threadId, row]));
    const unreadOf = new Map(unread.map((row) => [row.threadId, row._count._all]));

    const drifted: { id: string; at: number }[] = [];
    for (const thread of others) {
        const total = totalOf.get(thread.id);
        const at = total?._max.sentAt?.getTime() ?? 0;
        if (
            !total ||
            total._count._all !== thread.messageCount ||
            (unreadOf.get(thread.id) ?? 0) !== thread.unreadCount ||
            at !== thread.lastMessageAt.getTime()
        ) {
            drifted.push({ id: thread.id, at });
        }
    }
    return drifted
        .sort((left, right) => right.at - left.at)
        .slice(0, REFRESH_BATCH)
        .map((thread) => thread.id);
}

/* -------------------------------------------------------------------------- */
/* Reconciling                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Flags that moved somewhere else.
 *
 * Somebody reads a message on their phone and it has to be read here too. Where
 * the server keeps a modseq this is one command for everything that changed
 * since last time; where it does not, the flags of the window are asked for
 * outright, which is one command and a few kilobytes.
 */
export async function reconcileFlags(
    client: ImapFlow,
    folder: FolderRow,
    highestModseq: bigint | null
): Promise<number> {
    const held = await prisma.mailMessage.findMany({
        where: { folderId: folder.id },
        select: {
            id: true,
            uid: true,
            seen: true,
            flagged: true,
            answered: true,
            important: true
        },
        orderBy: { uid: "desc" },
        take: WINDOW
    });
    if (held.length === 0) return 0;

    const changed = new Map<number, Set<string>>();
    const uids = held.map((row) => Number(row.uid));
    const useModseq =
        folder.highestModseq !== null &&
        highestModseq !== null &&
        highestModseq > folder.highestModseq;
    try {
        for await (const message of client.fetch(
            useModseq ? { uid: `${Math.min(...uids)}:*` } : uids,
            { uid: true, flags: true },
            {
                uid: true,
                ...(useModseq && folder.highestModseq ? { changedSince: folder.highestModseq } : {})
            }
        )) {
            changed.set(message.uid, message.flags ?? new Set<string>());
        }
    } catch {
        return 0;
    }

    // Seen on any message here, the keyword is the folder saying it keeps them.
    const keywords = folder.keywords || [...changed.values()].some((flags) => flags.has(IMPORTANT));
    if (keywords && !folder.keywords) await learnKeywords(folder.id);

    let updated = 0;
    for (const row of held) {
        const flags = changed.get(Number(row.uid));
        if (!flags) continue;
        // A flag written here whose push to the server has not finished keeps
        // its value: the server has not been told yet, and what it says now is
        // what it said before - see `pending-flags`.
        const local = heldFlags(row.id);
        const seen = local.seen ?? flags.has("\\Seen");
        const flagged = local.flagged ?? flags.has("\\Flagged");
        const answered = flags.has("\\Answered");
        const important = local.important ?? importantFrom(flags, keywords, row.important);
        if (
            seen === row.seen &&
            flagged === row.flagged &&
            answered === row.answered &&
            important === row.important
        ) {
            continue;
        }
        await prisma.mailMessage.update({
            where: { id: row.id },
            data: { seen, flagged, answered, important }
        });
        updated += 1;
    }
    return updated;
}

/** Remember that a folder keeps keywords, so the next pass believes its silence. */
async function learnKeywords(folderId: string): Promise<void> {
    await prisma.mailFolder.update({ where: { id: folderId }, data: { keywords: true } });
}

/**
 * Put back what the newest window is missing.
 *
 * A row lost by mistake is behind the cursor, so nothing else ever fetches it
 * again: this is what brings it back, and what repairs a cache that lost rows
 * before this existed. One uid list of the window per pass, numbers only like
 * the search `reconcileDeletions` runs, because a count of the folder cannot see
 * a gap in its newest rows once older ones are held too. What it fetches is old
 * mail, not arrivals, so it is stored without rules, the junk filter or an away
 * reply.
 */
async function refillWindow(
    client: ImapFlow,
    account: AccountRow,
    folder: FolderRow,
    exists: number,
    extraHeaders: readonly string[],
    /** Where the arrivals pass reads from next: nothing at or past it is put
     *  back here, because it has not arrived yet. */
    cursor: number
): Promise<number> {
    if (exists === 0) return 0;
    const from = Math.max(1, exists - WINDOW + 1);
    const listed: number[] = [];
    try {
        for await (const message of client.fetch(`${from}:${exists}`, { uid: true })) {
            listed.push(message.uid);
        }
    } catch {
        return 0;
    }
    if (listed.length === 0) return 0;
    const lowest = listed.reduce((low, uid) => (uid < low ? uid : low), listed[0] ?? 0);
    const held = await prisma.mailMessage.findMany({
        where: { folderId: folder.id, uid: { gte: BigInt(lowest) } },
        select: { uid: true }
    });
    const listedSet = new Set(listed);
    const skipped = [...(unstored.get(folder.id) ?? [])].filter((uid) => listedSet.has(uid));
    unstored.set(folder.id, new Set(skipped));
    const known = new Set([
        ...held.map((row) => Number(row.uid)),
        ...skipped,
        // Listed only because this session has not been told they left.
        ...removedFrom(folder.id)
    ]);
    const missing = missingFromWindow(listed, known, WINDOW, cursor);
    if (missing.length === 0) return 0;
    const fetched = await collect(client, missing.join(","), { uid: true }, extraHeaders);
    if (fetched.length === 0) return 0;
    return storeMessages(client, account, folder, fetched, false);
}

/**
 * Every account due a pass, oldest first.
 *
 * Due is decided per account from its own interval, so a mailbox somebody set to
 * check every minute is not held up by twenty that check every ten.
 */
export async function accountsToSync(): Promise<string[]> {
    const now = Date.now();
    const accounts = await prisma.mailAccount.findMany({
        // A refused mailbox only once the shortest backoff could have passed;
        // the exact wait is `mayTryMailbox`'s. Left out entirely, as it used to
        // be, it never recovered from a token endpoint that missed one answer.
        where: {
            OR: [
                { state: { not: "auth" } },
                { lastSyncAt: null },
                { lastSyncAt: { lte: new Date(now - REFUSED_RETRY_MIN_MS) } }
            ]
        },
        select: {
            id: true,
            userId: true,
            pollSeconds: true,
            state: true,
            auth: true,
            lastSyncAt: true,
            lastOkAt: true,
            refusedSince: true,
            createdAt: true
        },
        orderBy: { lastSyncAt: { sort: "asc", nulls: "first" } },
        take: 200
    });
    const watching = watchedReaders();
    return accounts
        .filter((account) => {
            if (account.state === "auth") return mayTryMailbox(account, { now });
            if (!account.lastSyncAt) return true;
            // A mailbox somebody is looking at right now is asked far more often
            // than its own interval, which is set for a mailbox nobody has open.
            // Mail read in another client - a phone, Thunderbird, the provider's
            // own web page - showed up here five minutes later, which is not what
            // anybody means by their mail being in one place.
            const seconds = watching.has(account.userId)
                ? Math.min(account.pollSeconds, WATCHED_POLL_SECONDS)
                : account.pollSeconds;
            return now - account.lastSyncAt.getTime() >= seconds * 1000;
        })
        .map((account) => account.id);
}

/**
 * One folder per role, where the server has said which one is its own.
 *
 * A mailbox can hold two folders that read as the same role: the one its
 * provider files into, named in the account's language, and an English one
 * another client left behind years ago - "Elementos enviados" and "Sent" side by
 * side. Both matched, so the rail drew both as Sent and Polaris filed its copy
 * into whichever the database happened to answer with, which is how a message
 * sent from here ends up somewhere the provider's own webmail never looks.
 *
 * The server settles it: the folder it marked with SPECIAL-USE keeps the role
 * and the one that only matched a name loses it. It stays in the rail as the
 * ordinary folder it is - it exists on the server, and hiding it would be
 * pretending otherwise - and a role somebody chose themselves is never touched.
 */
async function settleDuplicateRoles(accountId: string): Promise<boolean> {
    const rows = await prisma.mailFolder.findMany({
        where: { accountId, role: { not: "none" }, roleLocked: false },
        select: { id: true, role: true, roleFlagged: true }
    });
    const flagged = new Set(rows.filter((row) => row.roleFlagged).map((row) => row.role));
    const losing = rows
        .filter((row) => !row.roleFlagged && flagged.has(row.role))
        .map((row) => row.id);
    if (losing.length === 0) return false;
    await prisma.mailFolder.updateMany({ where: { id: { in: losing } }, data: { role: "none" } });
    return true;
}
