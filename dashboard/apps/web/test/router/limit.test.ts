/**
 * The Sites page's status reads: no more than the limit run at once, the rest
 * start in order as places free, and a failure frees its place too.
 */

import { describe, expect, it } from "vitest";
import { limitConcurrency } from "@/lib/router/limit";

describe("limitConcurrency", () => {
    it("runs at most the limit at once, in order, and a failure frees its place", async () => {
        const run = limitConcurrency(4);
        let running = 0;
        let peak = 0;
        const started: number[] = [];
        const releases: (() => void)[] = [];
        const results = Array.from({ length: 10 }, (_, at) =>
            run(async () => {
                started.push(at);
                running++;
                peak = Math.max(peak, running);
                await new Promise<void>((resolve) => releases.push(resolve));
                running--;
                if (at === 0) throw new Error("away");
                return at;
            })
        );
        const settling = Promise.allSettled(results);
        await Promise.resolve();
        expect(started).toEqual([0, 1, 2, 3]);
        while (releases.length > 0) {
            releases.shift()!();
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const settled = await settling;
        expect(peak).toBe(4);
        expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(settled[0]!.status).toBe("rejected");
        expect(settled.slice(1).every(({ status }) => status === "fulfilled")).toBe(true);
    });
});
