/**
 * A shelf is where a set of books lives: somebody's own (personal finances)
 * or an organization's (a business). Every Finance row carries its key and
 * every read filters on it. Client-safe.
 */

export interface Shelf {
    readonly orgId: string | null;
    /** Set on a personal shelf only. */
    readonly userId: string | null;
    readonly orgName: string | null;
    /** "user:<id>" or "org:<id>", as the tables store it. */
    readonly key: string;
}

export type FinanceMode = "personal" | "business";

export function shelfKey(shelf: { orgId: string | null; userId: string | null }): string {
    if (shelf.orgId) return `org:${shelf.orgId}`;
    if (!shelf.userId) throw new Error("A personal shelf needs its owner");
    return `user:${shelf.userId}`;
}

/**
 * The mode a shelf starts in: an organization's books are a business, one's
 * own are personal. The settings screen can switch a personal shelf to
 * business (a sole trader) but an organization's always stays business.
 */
export function defaultMode(shelf: Pick<Shelf, "orgId">): FinanceMode {
    return shelf.orgId ? "business" : "personal";
}
