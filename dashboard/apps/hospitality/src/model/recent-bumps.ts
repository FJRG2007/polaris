/**
 * The kitchen display's "Recent" drawer: tickets a station bumped a moment ago,
 * so a cook who pressed Done by mistake can bring one back. Bounded both ways -
 * the last 20 tickets, none older than 30 minutes - so it stays one short list
 * on a busy night.
 */

export const RECENT_LIMIT = 20;
export const RECENT_MINUTES = 30;
/** The most lines read to build the list: 20 tickets of up to 10 dishes each. */
export const RECENT_LINES = 200;

export interface BumpedLine {
    readonly id: string;
    readonly orderId: string;
    readonly table: string;
    readonly name: string;
    readonly quantity: number;
    readonly readyAt: Date | null;
}

export interface RecentTicket {
    readonly orderId: string;
    readonly table: string;
    readonly readyAt: string;
    readonly lines: { readonly id: string; readonly name: string; readonly quantity: number }[];
}

/** The oldest bump the drawer still shows. */
export function recentSince(now: Date): Date {
    return new Date(now.getTime() - RECENT_MINUTES * 60_000);
}

/** Bumped lines grouped per check, the latest bump first, within the time and count bounds. */
export function recentBumps(lines: readonly BumpedLine[], now: Date): RecentTicket[] {
    const since = recentSince(now).getTime();
    const tickets = new Map<string, { table: string; at: number; lines: RecentTicket["lines"] }>();
    for (const line of lines) {
        const at = line.readyAt?.getTime();
        if (at === undefined || at < since || at > now.getTime() + 60_000) continue;
        const ticket = tickets.get(line.orderId) ?? { table: line.table, at, lines: [] };
        ticket.at = Math.max(ticket.at, at);
        ticket.lines.push({ id: line.id, name: line.name, quantity: line.quantity });
        tickets.set(line.orderId, ticket);
    }
    return [...tickets.entries()]
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, RECENT_LIMIT)
        .map(([orderId, ticket]) => ({ orderId, table: ticket.table, readyAt: new Date(ticket.at).toISOString(), lines: ticket.lines }));
}
