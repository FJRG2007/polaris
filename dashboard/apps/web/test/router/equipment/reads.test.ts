/**
 * The Router's reads are asked together, and two screens asking the same thing at
 * once make one request.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as reads from "@/app/(app)/router/reads";

describe("router reads", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("sends each read without waiting for the one before it", async () => {
        const asked: string[] = [];
        const answer: (() => void)[] = [];
        vi.stubGlobal("fetch", (url: string) => {
            asked.push(url);
            return new Promise((done) => answer.push(() => done({ json: async () => ({}) })));
        });
        const all = Promise.all([
            reads.listEquipmentAction(),
            reads.controllerViewAction(),
            reads.readDnsAction({ routerId: "r1" })
        ]);
        expect(asked).toEqual([
            "/api/router/reads/listEquipmentAction",
            "/api/router/reads/controllerViewAction",
            `/api/router/reads/readDnsAction?input=${encodeURIComponent('{"routerId":"r1"}')}`
        ]);
        answer.forEach((done) => done());
        await all;
    });
});
