/**
 * The kitchen display's "Recent" drawer: bumped tickets grouped per check, the
 * latest first, never older than half an hour and never more than 20.
 */

import { describe, expect, it } from "vitest";
import * as recent from "@polaris-app/hospitality/src/model/recent-bumps";

const now = new Date("2029-02-15T21:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const line = (id: string, orderId: string, minutes: number | null): recent.BumpedLine => ({
    id,
    orderId,
    table: `T-${orderId}`,
    name: `Dish ${id}`,
    quantity: 1,
    readyAt: minutes === null ? null : ago(minutes)
});

describe("hospitality recent bumps", () => {
    it("groups a check's lines into one ticket, the latest bump first", () => {
        const tickets = recent.recentBumps([line("a", "o1", 10), line("b", "o2", 2), line("c", "o1", 5)], now);
        expect(tickets.map((t) => t.orderId)).toEqual(["o2", "o1"]);
        expect(tickets[1]!.lines.map((l) => l.id)).toEqual(["a", "c"]);
        expect(tickets[1]!.readyAt).toBe(ago(5).toISOString());
        expect(tickets[1]!.table).toBe("T-o1");
    });

    it("leaves out a bump older than 30 minutes and a line with no bump time", () => {
        const tickets = recent.recentBumps([line("a", "o1", recent.RECENT_MINUTES + 1), line("b", "o2", null), line("c", "o3", recent.RECENT_MINUTES)], now);
        expect(tickets.map((t) => t.orderId)).toEqual(["o3"]);
        expect(recent.recentSince(now).toISOString()).toBe(ago(30).toISOString());
    });

    it("keeps the 20 latest tickets and drops the rest", () => {
        const lines = Array.from({ length: 25 }, (_, i) => line(`l${i}`, `o${i}`, i));
        const tickets = recent.recentBumps(lines, now);
        expect(tickets).toHaveLength(recent.RECENT_LIMIT);
        expect(tickets[0]!.orderId).toBe("o0");
        expect(tickets.at(-1)?.orderId).toBe("o19");
    });

    it("reads no more lines than 20 tickets can show", () => {
        expect(recent.RECENT_LIMIT).toBe(20);
        expect(recent.RECENT_LINES).toBeGreaterThanOrEqual(recent.RECENT_LIMIT);
    });

    it("draws nothing when nothing was bumped", () => {
        expect(recent.recentBumps([], now)).toEqual([]);
    });
});
