/** A device that is asked one thing at a time is never read in the middle of a command. */

import { describe, expect, it } from "vitest";
import { inTurnFor } from "@polaris-app/places/src/lib/drivers/write-batch";

describe("taking turns at a device", () => {
    it("runs one at a time per device, a failure passing the turn on", async () => {
        const order: string[] = [];
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const write = inTurnFor("plug", async () => {
            order.push("write");
            await gate;
            order.push("written");
            throw new Error("refused");
        });
        const read = inTurnFor("plug", async () => void order.push("read"));
        const other = inTurnFor("lamp", async () => void order.push("other"));
        await other;
        expect(order).toEqual(["write", "other"]);
        release();
        await expect(write).rejects.toThrow("refused");
        await read;
        expect(order).toEqual(["write", "other", "written", "read"]);
    });
});
