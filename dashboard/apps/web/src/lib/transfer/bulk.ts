/**
 * Moving a selection: several things of one kind, from one owner, to one
 * destination, in a single transaction - all of them or none. The same
 * authorization, clash and impact rules as one move (`service.ts`), checked for
 * every item up front.
 *
 * Only the caller's own account and organizations they run are destinations. A
 * selection is not offered to another person: an offer stands for one thing, and
 * thirty offers to accept one by one is not a transfer.
 */

import { audit } from "./service";
import { prisma } from "@polaris/db";
import { adapterFor } from "./registry";
import { isSameOwner, sumImpacts } from "./helpers";
import { TransferError } from "./errors";
import type { TransferPreview } from "./service";
import type { OrgActor } from "@/lib/orgs/org-service";
import type { TransferAdapter, TransferSubject, Tx } from "./adapter";
import { MAX_BULK_TRANSFER, type TransferDestination, type TransferImpact, type TransferKind, type TransferTarget } from "./kinds";

export interface BulkInput {
    readonly kind: TransferKind;
    readonly ids: readonly string[];
    readonly target: TransferTarget;
}

interface Resolved {
    readonly adapter: TransferAdapter;
    readonly subjects: readonly TransferSubject[];
    readonly destination: TransferDestination;
}

function destinationOf(actor: OrgActor, target: TransferTarget): TransferDestination {
    if (target.type === "org") return { type: "org", orgId: target.orgId };
    if (target.type === "self") return { type: "user", userId: actor.id };
    throw new TransferError("unsupported");
}

/** Every item loaded, let go by the caller, from one owner; the destination able to take them. */
async function resolveAll(actor: OrgActor, input: BulkInput): Promise<Resolved> {
    const ids = [...new Set(input.ids)];
    if (ids.length === 0 || ids.length > MAX_BULK_TRANSFER) throw new TransferError("tooMany");
    const adapter = adapterFor(input.kind);
    const destination = destinationOf(actor, input.target);
    const loaded = await Promise.all(ids.map((id) => adapter.load(id)));
    const subjects: TransferSubject[] = [];
    for (const subject of loaded) {
        // One the caller cannot let go of is answered like one that is not there.
        if (!subject || !(await adapter.authorizeSource(actor, subject))) throw new TransferError("notFound");
        subjects.push(subject);
    }
    const first = subjects[0]!;
    // A selection is one shelf's: the list it was picked from is.
    if (subjects.some((subject) => subject.orgId !== first.orgId || subject.userId !== first.userId)) throw new TransferError("unsupported");
    if (isSameOwner(first, destination)) throw new TransferError("sameOwner");
    for (const subject of subjects) {
        const refused = await adapter.refuses?.(subject, destination);
        if (refused) throw new TransferError(refused);
    }
    if (!(await adapter.authorizeDestination(actor, destination))) throw new TransferError("notAllowedDestination");
    return { adapter, subjects, destination };
}

/** The first clash any item would meet at the destination. */
async function assertNoClash(resolved: Resolved, db: Tx): Promise<void> {
    for (const subject of resolved.subjects) {
        const clash = await resolved.adapter.clash(db, subject, resolved.destination, null);
        if (clash) throw new TransferError(clash.kind === "name" ? "nameTaken" : "addressTaken", clash.value);
    }
}

/** What moving the whole selection would do, without doing it. */
export async function previewBulk(actor: OrgActor, input: BulkInput): Promise<TransferPreview> {
    const resolved = await resolveAll(actor, input);
    await assertNoClash(resolved, prisma);
    const parts = await Promise.all(resolved.subjects.map((subject) => resolved.adapter.preview(prisma, subject, resolved.destination)));
    return { name: String(resolved.subjects.length), mode: "now", impact: sumImpacts(parts) };
}

/** Move them all now, or none. */
export async function requestBulk(actor: OrgActor, input: BulkInput): Promise<{ status: "moved"; impact: TransferImpact; moved: number }> {
    const resolved = await resolveAll(actor, input);
    await assertNoClash(resolved, prisma);
    const { adapter, subjects, destination } = resolved;
    const moved = await prisma.$transaction(async (tx) => {
        const parts: TransferImpact[] = [];
        let count = 0;
        for (const before of subjects) {
            const current = await adapter.load(before.id, tx);
            if (!current) throw new TransferError("notFound");
            // Already there (a second try): nothing to do for this one.
            if (isSameOwner(current, destination)) continue;
            // Somebody else moved it between the checks and now: start over rather than guess.
            if (current.orgId !== before.orgId || current.userId !== before.userId) throw new TransferError("busy");
            // After the ones moved before it, so two of a kind landing together are caught too.
            const clash = await adapter.clash(tx, current, destination, null);
            if (clash) throw new TransferError(clash.kind === "name" ? "nameTaken" : "addressTaken", clash.value);
            parts.push(await adapter.move(tx, current, destination, null));
            await tx.transferRequest.deleteMany({ where: { kind: adapter.kind, resourceId: current.id } });
            count += 1;
        }
        return { impact: sumImpacts(parts), count };
    });
    for (const subject of subjects) await audit(actor.id, "transfer.completed", adapter.kind, subject, destination, { bulk: subjects.length });
    return { status: "moved", impact: moved.impact, moved: moved.count };
}

/**
 * The shelves a selection may go to: the same answer as for its first item,
 * once every item is known to be the caller's to let go.
 */
export async function bulkLeader(actor: OrgActor, kind: TransferKind, ids: readonly string[]): Promise<string> {
    const adapter = adapterFor(kind);
    const unique = [...new Set(ids)];
    if (unique.length === 0 || unique.length > MAX_BULK_TRANSFER) throw new TransferError("tooMany");
    const first = await adapter.load(unique[0]!);
    for (const id of unique) {
        const subject = await adapter.load(id);
        if (!subject || !(await adapter.authorizeSource(actor, subject)) || subject.orgId !== first?.orgId || subject.userId !== first?.userId) {
            throw new TransferError("notFound");
        }
    }
    return unique[0]!;
}
