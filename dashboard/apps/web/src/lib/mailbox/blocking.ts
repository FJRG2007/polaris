/**
 * Blocking a sender.
 *
 * **There is no such thing at the protocol level, and it is worth being straight
 * about that.** IMAP and SMTP have no notion of a sender somebody refuses: a
 * message is delivered to the mailbox by the sending server long before any
 * client sees it, and nothing a client says afterwards can stop the next one
 * arriving. Only the mail provider can refuse mail, and only some of them offer
 * a way to ask - none of it over IMAP.
 *
 * So what a block means here is the nearest honest thing: every message from
 * that address - or, for a domain, from anybody at it - goes straight to the
 * trash (or spam) as it arrives, and never appears in the inbox.
 *
 * Blocks live in a table of their own (`MailBlockedSender`). They used to be
 * one filter each, recognized by shape, which capped a mailbox at as many
 * blocks as it could hold filters and walked every one of them on every
 * arrival. A block saved that way is moved into the table the next time the
 * Blocked screen opens (`adoptFilterBlocks`), and until then it keeps working
 * as the filter it is.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { ownedAccount } from "./access";
import { recordAudit } from "@/lib/audit-service";
import { applyDefinitionToInbox, deleteRule, listRules, type MailRuleView } from "./rules";
import {
    blockNameKey,
    blockSearchKey,
    blockValueOf,
    type BlockAction,
    type BlockInput,
    type BlockKind
} from "./block-value";

/** Somebody whose mail never reaches the inbox. */
export interface BlockedSender {
    readonly id: string;
    /** The address or domain, lowercase. */
    readonly value: string;
    readonly kind: BlockKind;
    /** The name they were shown under when they were blocked, if any. */
    readonly name: string;
    readonly as: BlockAction;
    /** How many messages it has caught, so a block that is doing nothing is
     *  visible as one. */
    readonly caught: number;
    readonly createdAt: string;
}

/** One page of the list, with how many there are in all for what was asked. */
export interface BlockedPage {
    readonly items: readonly BlockedSender[];
    readonly total: number;
    /** The id to ask for the next page after, or null at the end. */
    readonly next: string | null;
}

/** How many blocks one page holds, and how many a mailbox may hold at all. */
export const BLOCKED_PAGE = 50;
export const BLOCKED_LIMIT = 1_000_000;
/** How many ids one unblock may name, and rows one import call may carry. */
export const UNBLOCK_BATCH = 500;
export const IMPORT_BATCH = 1000;

/** Why a block could not be added, in the words the screen says it in. */
export class MailBlockError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MailBlockError";
    }
}

const COLUMNS = {
    id: true,
    value: true,
    kind: true,
    name: true,
    action: true,
    caught: true,
    createdAt: true
} as const;

function toView(row: {
    id: string;
    value: string;
    kind: string;
    name: string;
    action: string;
    caught: number;
    createdAt: Date;
}): BlockedSender {
    return {
        id: row.id,
        value: row.value,
        kind: row.kind === "domain" ? "domain" : "address",
        name: row.name,
        as: row.action === "junk" ? "junk" : "trash",
        caught: row.caught,
        createdAt: row.createdAt.toISOString()
    };
}

/** Whether a filter is a block saved before blocks had a table, read off its
 *  shape: one condition, on the sender matching exactly, and one action that
 *  takes the message out of the inbox - with or without "stop" after it. */
export function blockedBy(rule: MailRuleView): { address: string; as: BlockAction } | null {
    const { groups } = rule.definition.conditions;
    const actions = core.mailFilterActions(rule.definition);
    if (groups.length !== 1 || groups[0]!.items.length !== 1 || actions.length !== 1) return null;
    const condition = groups[0]!.items[0]!;
    const [action] = actions;
    if (!action) return null;
    if (condition.kind !== "from" || condition.operator !== "is") return null;
    if (condition.alternatives?.length || condition.caseSensitive) return null;
    if (condition.part === "name") return null;
    if (action.kind !== "trash" && action.kind !== "junk") return null;
    return { address: condition.value, as: action.kind };
}

/**
 * Move the blocks this mailbox saved as filters into the block table, and take
 * the filters away. Bounded by the filter cap (a hundred), idempotent - a
 * block already in the table is skipped - and switched-off ones are left as
 * the filters they are, since a block has no "off".
 */
export async function adoptFilterBlocks(userId: string, accountId: string): Promise<number> {
    const rules = await listRules(userId, accountId);
    const adopted = rules.flatMap((rule) => {
        const shape = rule.enabled ? blockedBy(rule) : null;
        const block = shape ? blockValueOf(shape.address) : null;
        return shape && block
            ? [{ ruleId: rule.id, block, as: shape.as, caught: rule.matchCount }]
            : [];
    });
    if (adopted.length === 0) return 0;
    await prisma.mailBlockedSender.createMany({
        data: adopted.map(({ block, as, caught }) => ({
            accountId,
            value: block.value,
            kind: block.kind,
            domain: block.domain,
            action: as,
            caught
        })),
        skipDuplicates: true
    });
    for (const { ruleId } of adopted) await deleteRule(userId, accountId, ruleId);
    return adopted.length;
}

/**
 * One page of who this mailbox refuses, newest first. `query` narrows it to
 * blocks whose address, domain or name starts with what was typed - each a
 * prefix search on its own index, so a list of a million answers as fast as a
 * list of ten.
 */
export async function listBlockedSenders(
    userId: string,
    accountId: string,
    options: { query?: string; after?: string | null; take?: number } = {}
): Promise<BlockedPage> {
    await ownedAccount(userId, accountId);
    const take = Math.min(Math.max(options.take ?? BLOCKED_PAGE, 1), 200);
    const query = blockSearchKey(options.query ?? "");
    const where = {
        accountId,
        ...(query
            ? {
                  OR: [
                      { value: { startsWith: query } },
                      { domain: { startsWith: query } },
                      { nameKey: { startsWith: query } }
                  ]
              }
            : {})
    };
    const [rows, total] = await Promise.all([
        prisma.mailBlockedSender.findMany({
            where,
            select: COLUMNS,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: take + 1,
            ...(options.after ? { cursor: { id: options.after }, skip: 1 } : {})
        }),
        prisma.mailBlockedSender.count({ where })
    ]);
    const items = rows.slice(0, take).map(toView);
    return { items, total, next: rows.length > take ? (items.at(-1)?.id ?? null) : null };
}

/** The definition a block runs over the mail already in the inbox. */
function blockDefinition(block: BlockInput): core.MailFilterDefinition {
    const items: core.MailFilterCondition[] =
        block.kind === "address"
            ? [{ id: "address", kind: "from", operator: "is", value: block.value, part: "address" }]
            : [
                  { id: "domain", kind: "from", operator: "is", value: block.value, part: "domain" },
                  {
                      id: "subdomain",
                      kind: "from",
                      operator: "ends-with",
                      value: `.${block.value}`,
                      part: "domain"
                  }
              ];
    return {
        triggers: [{ id: "arrival", kind: "arrival" }],
        conditions: { match: "all", groups: [{ id: "block", match: "any", items }] },
        actions: [{ id: "step", kind: block.as }]
    };
}

async function roomFor(accountId: string, adding: number): Promise<number> {
    const held = await prisma.mailBlockedSender.count({ where: { accountId } });
    return Math.max(0, Math.min(adding, BLOCKED_LIMIT - held));
}

/**
 * Refuse a sender or a domain from now on, and clear out what they have
 * already sent - the half people actually mean by "block": somebody blocking
 * a sender is looking at mail from them right now. The clearing runs behind
 * the answer; it can move thousands of messages.
 */
export async function blockSender(
    userId: string,
    accountId: string,
    block: BlockInput
): Promise<BlockedSender | null> {
    await ownedAccount(userId, accountId);
    const existing = await prisma.mailBlockedSender.findUnique({
        where: { accountId_value: { accountId, value: block.value } },
        select: COLUMNS
    });
    // Already refused: leave the block that is doing it alone.
    if (existing) return toView(existing);
    if ((await roomFor(accountId, 1)) === 0)
        throw new MailBlockError("This mailbox has as many blocked senders as it can hold.");
    const row = await prisma.mailBlockedSender.create({
        data: {
            accountId,
            value: block.value,
            kind: block.kind,
            domain: block.domain,
            name: block.name,
            nameKey: blockNameKey(block.name),
            action: block.as
        },
        select: COLUMNS
    });
    await recordAudit({
        actorId: userId,
        action: "mail.block.create",
        targetType: "mail-account",
        targetId: accountId,
        metadata: { kind: block.kind }
    });
    void applyDefinitionToInbox(accountId, blockDefinition(block))
        .then(async (caught) => {
            if (caught > 0)
                await prisma.mailBlockedSender.update({
                    where: { id: row.id },
                    data: { caught: { increment: caught }, lastCaughtAt: new Date() }
                });
        })
        .catch((caught) => console.error(caught));
    return toView(row);
}

/**
 * Add many at once, from an imported list. Rows already blocked are skipped,
 * not counted twice; nothing already in the inbox is cleared, since a list of
 * thousands would move mail for minutes. How many were added.
 */
export async function importBlockedSenders(
    userId: string,
    accountId: string,
    blocks: readonly BlockInput[]
): Promise<number> {
    await ownedAccount(userId, accountId);
    const unique = [...new Map(blocks.slice(0, IMPORT_BATCH).map((one) => [one.value, one])).values()];
    const room = await roomFor(accountId, unique.length);
    if (room === 0 && unique.length > 0)
        throw new MailBlockError("This mailbox has as many blocked senders as it can hold.");
    const { count } = await prisma.mailBlockedSender.createMany({
        data: unique.slice(0, room).map((block) => ({
            accountId,
            value: block.value,
            kind: block.kind,
            domain: block.domain,
            name: block.name,
            nameKey: blockNameKey(block.name),
            action: block.as
        })),
        skipDuplicates: true
    });
    if (count > 0)
        await recordAudit({
            actorId: userId,
            action: "mail.block.import",
            targetType: "mail-account",
            targetId: accountId,
            metadata: { count }
        });
    return count;
}

/** Take blocks off. What was already thrown away stays thrown away - it is in
 *  the trash, where it can be fetched back by hand. How many were removed. */
export async function unblockSenders(
    userId: string,
    accountId: string,
    ids: readonly string[]
): Promise<number> {
    await ownedAccount(userId, accountId);
    const { count } = await prisma.mailBlockedSender.deleteMany({
        where: { accountId, id: { in: [...ids].slice(0, UNBLOCK_BATCH) } }
    });
    if (count > 0)
        await recordAudit({
            actorId: userId,
            action: "mail.block.delete",
            targetType: "mail-account",
            targetId: accountId,
            metadata: { count }
        });
    return count;
}

/** Every block of a mailbox, a page at a time, for the export to stream. */
export async function* allBlockedSenders(
    userId: string,
    accountId: string
): AsyncGenerator<BlockedSender> {
    await ownedAccount(userId, accountId);
    let after: string | undefined;
    for (;;) {
        const rows = await prisma.mailBlockedSender.findMany({
            where: { accountId },
            select: COLUMNS,
            orderBy: { id: "asc" },
            take: 2000,
            ...(after ? { cursor: { id: after }, skip: 1 } : {})
        });
        for (const row of rows) yield toView(row);
        if (rows.length < 2000) return;
        after = rows.at(-1)!.id;
    }
}
