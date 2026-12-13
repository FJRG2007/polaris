/**
 * Handing something owned to another owner, after GitHub's "Transfer ownership":
 *
 * - the caller must be able to let it go where it is, and the destination must
 *   let them (or the person) hold one there;
 * - between the caller's own account and organizations they run, it moves at
 *   once;
 * - to another person it becomes an offer they accept or decline, standing for
 *   one day (`OFFER_TTL_MS`);
 * - the same name or address already at the destination refuses the move, and a
 *   new name may be given to settle a name;
 * - what only made sense under the old owner is dropped and reported.
 *
 * The move is one database transaction (nothing half-moved) and repeating it is
 * harmless: a thing already at its destination answers as done. Authorization of
 * both sides, and the pending offer, are here; tables are the adapters' business.
 */

import { prisma } from "@polaris/db";
import type { OrgPermission } from "@polaris/core";
import { adapterFor } from "./registry";
import { TransferError } from "./errors";
import { recordAudit } from "@/lib/audit-service";
import { notify } from "@/lib/notifications/dispatch";
import { resolveAccountById, resolveNamedAccount } from "@/lib/people-search";
import { destinationOrgId, isSameOwner } from "./helpers";
import { wordsFor } from "@/lib/notifications/notice-words";
import type { TransferAdapter, TransferSubject } from "./adapter";
import { orgIdsWhere, type OrgActor } from "@/lib/orgs/org-service";
import {
    OFFER_TTL_MS,
    type TransferDestination,
    type TransferImpact,
    type TransferKind,
    type TransferTarget
} from "./kinds";

export interface TransferInput {
    readonly kind: TransferKind;
    readonly id: string;
    readonly target: TransferTarget;
    /** A new name chosen to settle a name clash. */
    readonly newName?: string | null;
}

export type TransferResult =
    | { readonly status: "moved"; readonly impact: TransferImpact }
    | {
          readonly status: "offered";
          readonly to: string;
          readonly expiresAt: Date;
          readonly impact: TransferImpact;
      };

export interface TransferPreview {
    readonly name: string;
    readonly mode: "now" | "offer";
    readonly impact: TransferImpact;
}

export interface TransferOffer {
    readonly id: string;
    readonly kind: TransferKind;
    readonly name: string;
    readonly from: string;
    readonly expiresAt: Date;
}

interface Resolved {
    readonly adapter: TransferAdapter;
    readonly subject: TransferSubject;
    readonly destination: TransferDestination;
    readonly person: { readonly id: string; readonly name: string } | null;
}

function cleanName(name: string | null | undefined): string | null {
    const trimmed = name?.trim();
    return trimmed ? trimmed : null;
}

/** The sender's name as the recipient reads it. */
async function displayName(userId: string, fallback: string): Promise<string> {
    const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, username: true }
    });
    return row?.name || (row?.username ? `@${row.username}` : fallback);
}

/** Everything both the preview and the real move check, in the same order. */
async function resolve(actor: OrgActor, input: TransferInput): Promise<Resolved> {
    const adapter = adapterFor(input.kind);
    const subject = await adapter.load(input.id);
    if (!subject) throw new TransferError("notFound");
    // A thing the caller cannot let go of is answered like one that is not there.
    if (!(await adapter.authorizeSource(actor, subject))) throw new TransferError("notFound");

    let destination: TransferDestination;
    let person: Resolved["person"] = null;
    if (input.target.type === "org") destination = { type: "org", orgId: input.target.orgId };
    else if (input.target.type === "self") destination = { type: "user", userId: actor.id };
    else {
        const found =
            input.target.type === "user"
                ? await resolveAccountById(actor, input.target.userId, { excludeViewer: true })
                : await resolveNamedAccount(actor, input.target.identifier, {
                      excludeViewer: true
                  });
        if (!found) throw new TransferError("personNotFound");
        person = {
            id: found.id,
            name: found.name || (found.username ? `@${found.username}` : found.id)
        };
        destination = { type: "user", userId: found.id };
    }
    if (isSameOwner(subject, destination)) throw new TransferError("sameOwner");
    const refused = await adapter.refuses?.(subject, destination);
    if (refused) throw new TransferError(refused);
    return { adapter, subject, destination, person };
}

/** Whether the destination may take it: the caller for their own shelves, the person for an offer. */
async function mayHold(actor: OrgActor, resolved: Resolved): Promise<boolean> {
    if (!resolved.person) return resolved.adapter.authorizeDestination(actor, resolved.destination);
    const target = await prisma.user.findUnique({
        where: { id: resolved.person.id },
        select: { id: true, isAdmin: true, bannedAt: true, disabledAt: true }
    });
    if (!target || target.bannedAt || target.disabledAt) return false;
    return resolved.adapter.authorizeDestination(
        { id: target.id, isAdmin: target.isAdmin },
        resolved.destination
    );
}

async function assertNoClash(
    resolved: Resolved,
    newName: string | null,
    db: Parameters<TransferAdapter["clash"]>[0]
): Promise<void> {
    const clash = await resolved.adapter.clash(db, resolved.subject, resolved.destination, newName);
    if (clash)
        throw new TransferError(clash.kind === "name" ? "nameTaken" : "addressTaken", clash.value);
}

/** What a transfer would do, without doing it. Refuses what the real one would refuse. */
export async function previewTransfer(
    actor: OrgActor,
    input: TransferInput
): Promise<TransferPreview> {
    const resolved = await resolve(actor, input);
    if (!(await mayHold(actor, resolved))) throw new TransferError("notAllowedDestination");
    await assertNoClash(resolved, cleanName(input.newName), prisma);
    const impact = await resolved.adapter.preview(prisma, resolved.subject, resolved.destination);
    return { name: resolved.subject.name, mode: resolved.person ? "offer" : "now", impact };
}

/**
 * The move, in one transaction. Idempotent: a thing already at the destination
 * is reported as moved with nothing changed. `offerId` is removed in the same
 * transaction, so an accepted offer cannot be accepted twice.
 */
async function executeMove(
    adapter: TransferAdapter,
    before: TransferSubject,
    destination: TransferDestination,
    newName: string | null,
    offerId: string | null
): Promise<TransferImpact> {
    return prisma.$transaction(async (tx) => {
        const current = await adapter.load(before.id, tx);
        if (!current) throw new TransferError("notFound");
        if (isSameOwner(current, destination)) {
            if (offerId) await tx.transferRequest.deleteMany({ where: { id: offerId } });
            return { moves: [], drops: [] };
        }
        // Somebody else moved it between the checks and now: start over rather than guess.
        if (current.orgId !== before.orgId || current.userId !== before.userId)
            throw new TransferError("busy");
        const clash = await adapter.clash(tx, current, destination, newName);
        if (clash)
            throw new TransferError(
                clash.kind === "name" ? "nameTaken" : "addressTaken",
                clash.value
            );
        const impact = await adapter.move(tx, current, destination, newName);
        await tx.transferRequest.deleteMany({
            where: { kind: adapter.kind, resourceId: current.id }
        });
        return impact;
    });
}

export async function audit(
    actorId: string,
    action: string,
    kind: TransferKind,
    subject: TransferSubject,
    destination: TransferDestination,
    extra: Record<string, unknown> = {}
): Promise<void> {
    const metadata = {
        name: subject.name,
        fromOrgId: subject.orgId,
        toOrgId: destinationOrgId(destination),
        toUserId: destination.type === "user" ? destination.userId : null,
        ...extra
    };
    // The record lands on both organizations' histories, and always on the actor's.
    const orgs = [
        ...new Set(
            [subject.orgId, destinationOrgId(destination)].filter((id): id is string => id !== null)
        )
    ];
    if (orgs.length === 0)
        await recordAudit({ actorId, action, targetType: kind, targetId: subject.id, metadata });
    for (const orgId of orgs)
        await recordAudit({
            actorId,
            action,
            targetType: kind,
            targetId: subject.id,
            orgId,
            metadata
        });
}

/** Move it now, or offer it to the person named. */
export async function requestTransfer(
    actor: OrgActor,
    input: TransferInput
): Promise<TransferResult> {
    const resolved = await resolve(actor, input);
    const newName = cleanName(input.newName);
    if (!(await mayHold(actor, resolved))) throw new TransferError("notAllowedDestination");
    await assertNoClash(resolved, newName, prisma);
    const { adapter, subject, destination, person } = resolved;

    if (!person) {
        const impact = await executeMove(adapter, subject, destination, newName, null);
        await audit(actor.id, "transfer.completed", adapter.kind, subject, destination, {
            newName
        });
        return { status: "moved", impact };
    }

    const expiresAt = new Date(Date.now() + OFFER_TTL_MS);
    const data = {
        kind: adapter.kind,
        resourceId: subject.id,
        resourceName: subject.name,
        fromUserId: actor.id,
        fromOrgId: subject.orgId,
        toUserId: person.id,
        newName,
        expiresAt
    };
    await prisma.transferRequest.upsert({
        where: { kind_resourceId: { kind: adapter.kind, resourceId: subject.id } },
        create: data,
        update: { ...data, createdAt: new Date() }
    });
    const impact = await adapter.preview(prisma, subject, destination);
    const t = await wordsFor(person.id, "notices");
    const from = await displayName(actor.id, t("transfers.somebody"));
    await notify({
        userId: person.id,
        event: "account.transfer",
        title: t("transfers.offeredTitle", { from, name: subject.name }),
        body: t("transfers.offeredBody"),
        href: "/account/organizations",
        actionRequired: true
    }).catch(() => undefined);
    await audit(actor.id, "transfer.offered", adapter.kind, subject, destination);
    return { status: "offered", to: person.name, expiresAt, impact };
}

/** The offers waiting for this person. Lapsed ones are cleared on the way. */
export async function listOffers(userId: string): Promise<TransferOffer[]> {
    const now = new Date();
    await prisma.transferRequest.deleteMany({
        where: { toUserId: userId, expiresAt: { lte: now } }
    });
    const rows = await prisma.transferRequest.findMany({
        where: { toUserId: userId },
        orderBy: { createdAt: "desc" },
        take: 100
    });
    const senders = await prisma.user.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.fromUserId))] } },
        select: { id: true, name: true, username: true }
    });
    return rows.map((row) => {
        const sender = senders.find((user) => user.id === row.fromUserId);
        return {
            id: row.id,
            kind: row.kind as TransferKind,
            name: row.newName ?? row.resourceName,
            from: sender?.name || (sender?.username ? `@${sender.username}` : ""),
            expiresAt: row.expiresAt
        };
    });
}

async function ownOffer(userId: string, offerId: string) {
    const offer = await prisma.transferRequest.findFirst({
        where: { id: offerId, toUserId: userId }
    });
    if (!offer) throw new TransferError("notFound");
    if (offer.expiresAt <= new Date()) {
        await prisma.transferRequest.deleteMany({ where: { id: offer.id } });
        throw new TransferError("expired");
    }
    return offer;
}

async function tell(
    userId: string,
    key: "acceptedTitle" | "declinedTitle",
    who: string,
    name: string
): Promise<void> {
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "account.transfer",
        title: t(`transfers.${key}`, { who, name }),
        href: "/account/organizations"
    }).catch(() => undefined);
}

/** Take what was offered. Both sides are checked again, now. */
export async function acceptOffer(actor: OrgActor, offerId: string): Promise<TransferImpact> {
    const offer = await ownOffer(actor.id, offerId);
    const adapter = adapterFor(offer.kind as TransferKind);
    const [subject, sender] = await Promise.all([
        adapter.load(offer.resourceId),
        prisma.user.findUnique({
            where: { id: offer.fromUserId },
            select: { id: true, isAdmin: true, bannedAt: true, disabledAt: true }
        })
    ]);
    const destination: TransferDestination = { type: "user", userId: actor.id };
    const live =
        subject &&
        sender &&
        !sender.bannedAt &&
        !sender.disabledAt &&
        subject.orgId === offer.fromOrgId &&
        (await adapter.authorizeSource({ id: sender.id, isAdmin: sender.isAdmin }, subject));
    if (!subject || !live) {
        await prisma.transferRequest.deleteMany({ where: { id: offer.id } });
        throw new TransferError("notFound");
    }
    if (!(await adapter.authorizeDestination(actor, destination)))
        throw new TransferError("notAllowedDestination");
    const impact = await executeMove(adapter, subject, destination, offer.newName, offer.id);
    await audit(actor.id, "transfer.accepted", adapter.kind, subject, destination, {
        fromUserId: offer.fromUserId
    });
    await tell(offer.fromUserId, "acceptedTitle", await displayName(actor.id, ""), subject.name);
    return impact;
}

/** Turn an offer down. */
export async function declineOffer(actor: OrgActor, offerId: string): Promise<void> {
    const offer = await ownOffer(actor.id, offerId);
    await prisma.transferRequest.deleteMany({ where: { id: offer.id } });
    await audit(
        actor.id,
        "transfer.declined",
        offer.kind as TransferKind,
        { id: offer.resourceId, name: offer.resourceName, orgId: offer.fromOrgId, userId: null },
        { type: "user", userId: actor.id }
    );
    await tell(
        offer.fromUserId,
        "declinedTitle",
        await displayName(actor.id, ""),
        offer.resourceName
    );
}

/** A choice in the destination picker: the caller's own account, or an organization. */
export interface DestinationChoice {
    readonly type: "self" | "org";
    readonly id: string;
    readonly name: string;
}

/**
 * The shelves the caller may put one of these on: their own account, and each
 * organization where they may make one, searched by name or handle. The shelf it is on now
 * is left out.
 */
export async function listDestinations(
    actor: OrgActor,
    kind: TransferKind,
    id: string,
    query: string
): Promise<{ self: boolean; orgs: DestinationChoice[] }> {
    const adapter = adapterFor(kind);
    const subject = await adapter.load(id);
    if (!subject || !(await adapter.authorizeSource(actor, subject)))
        throw new TransferError("notFound");
    const self: TransferDestination = { type: "user", userId: actor.id };
    const ownAllowed =
        !isSameOwner(subject, self) &&
        !(await adapter.refuses?.(subject, self)) &&
        (await adapter.authorizeDestination(actor, self));
    const ids = (await orgIdsWhere(actor, adapter.createPermission as OrgPermission)).filter(
        (orgId) => orgId !== subject.orgId
    );
    const term = query.trim();
    const handle = term.replace(/^@/, "").toLowerCase();
    const rows =
        ids.length === 0
            ? []
            : await prisma.organization.findMany({
                  where: {
                      id: { in: ids },
                      ...(term
                          ? {
                                OR: [
                                    { name: { contains: term, mode: "insensitive" } },
                                    { slug: { contains: handle } }
                                ]
                            }
                          : {})
                  },
                  orderBy: { name: "asc" },
                  take: 50,
                  select: { id: true, name: true }
              });
    const orgs: DestinationChoice[] = [];
    for (const org of rows) {
        const to: TransferDestination = { type: "org", orgId: org.id };
        if (
            (await adapter.refuses?.(subject, to)) ||
            !(await adapter.authorizeDestination(actor, to))
        )
            continue;
        orgs.push({ type: "org", id: org.id, name: org.name });
    }
    return { self: ownAllowed, orgs };
}

/** Whether the caller may hand this over where it is now - what a screen asks to show or disable its Transfer button. */
export async function mayTransfer(
    actor: OrgActor,
    kind: TransferKind,
    id: string
): Promise<boolean> {
    const adapter = adapterFor(kind);
    const subject = await adapter.load(id);
    return subject !== null && (await adapter.authorizeSource(actor, subject));
}
