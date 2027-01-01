/**
 * What needs the person, in one list: the sessions asking them something,
 * oldest wait first as the list is read, then the ones that finished while
 * nobody was looking. Pure.
 */

export interface AttentionItem {
    readonly id: string;
    readonly title: string;
    readonly why: "asking" | "unread";
}

export function attentionItems(
    rows: readonly { readonly id: string; readonly title: string; readonly state: string }[],
    unread: ReadonlySet<string>
): AttentionItem[] {
    // Rows come newest first; whoever has waited longest leads.
    const asking = rows.filter((row) => row.state === "waiting").reverse();
    const finished = rows.filter((row) => row.state !== "waiting" && unread.has(row.id));
    return [
        ...asking.map((row) => ({ id: row.id, title: row.title, why: "asking" as const })),
        ...finished.map((row) => ({ id: row.id, title: row.title, why: "unread" as const }))
    ];
}
