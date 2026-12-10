/**
 * What one kind of owned thing has to say about moving: who may let it go, who
 * may take it, what travels with it and what stays behind. Everything shared -
 * the pending offer, the audit trail, the all-or-nothing transaction - is in
 * `service.ts`; an adapter only knows its own tables.
 */

import type { Prisma } from "@polaris/db";
import type { OrgActor } from "@/lib/orgs/org-service";
import type { TransferErrorCode } from "./errors";
import type { TransferDestination, TransferImpact, TransferKind } from "./kinds";

/** A thing as the adapter found it, reduced to what every kind has. */
export interface TransferSubject {
    readonly id: string;
    readonly name: string;
    /** The organization that owns it now, or null for somebody's own account. */
    readonly orgId: string | null;
    /** The person whose own account holds it; null on an organization's shelf
     *  where the row does not name one. */
    readonly userId: string | null;
}

export type Tx = Prisma.TransactionClient;

/** A clash at the destination: the same name, or the same address. */
export interface TransferClash {
    readonly kind: "name" | "address";
    readonly value: string;
}

export interface TransferAdapter {
    readonly kind: TransferKind;
    /** The organization permission that lets somebody make one of these on that
     *  organization's shelf; the destination check is built on it. */
    readonly createPermission: string;
    /** A destination this kind can never go to, as an error code; null when it can. */
    refuses?(subject: TransferSubject, destination: TransferDestination): Promise<TransferErrorCode | null>;
    load(id: string, db?: Tx): Promise<TransferSubject | null>;
    /** May this caller let it go: the right to delete or administer it where it is now. */
    authorizeSource(actor: OrgActor, subject: TransferSubject): Promise<boolean>;
    /** May this account hold one there. For an organization this is the
     *  permission to create one of these on its shelf. */
    authorizeDestination(actor: OrgActor, destination: TransferDestination): Promise<boolean>;
    /** Whether something already sits at the destination that this would collide with. */
    clash(db: Tx, subject: TransferSubject, destination: TransferDestination, newName: string | null): Promise<TransferClash | null>;
    /** What a move would carry and drop, counted without changing anything. */
    preview(db: Tx, subject: TransferSubject, destination: TransferDestination): Promise<TransferImpact>;
    /** The move itself, inside the caller's transaction: owner columns, children, dropped grants. */
    move(db: Tx, subject: TransferSubject, destination: TransferDestination, newName: string | null): Promise<TransferImpact>;
}
