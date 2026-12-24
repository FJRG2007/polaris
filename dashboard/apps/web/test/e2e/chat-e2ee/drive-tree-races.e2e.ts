/**
 * Concurrent changes to one account's encrypted Drive tree, from two devices
 * at once, against the real database the browser scenarios run on: the
 * server's checks (a move makes no cycle, a parent is a folder, a delete finds
 * every child) must still hold when the writes land together.
 *
 * a. Two folders moved into each other at once: one move lands, the other is
 *    refused as a cycle, and both folders still reach the root;
 * b. a folder made inside a folder being deleted: either it lands first and
 *    goes with the delete, or it is refused for having no parent - never a
 *    node left behind whose parent is gone.
 *
 * The rows are opaque to the server, so the envelopes here are fixture bytes.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import * as session from "./support/session";
import { afterAll, describe, expect, it } from "vitest";
import * as nodes from "../../../src/lib/drive/e2ee/nodes";

const seed = session.readSeed();
const owner = seed.users.hal;
const made: string[] = [];

function folder(parentId: string, name: string): nodes.NodeInput {
    const id = randomUUID();
    made.push(id);
    return {
        id,
        parentId,
        keyVersion: 1,
        wrappedKey: new Uint8Array(48).fill(1),
        metadata: new Uint8Array(64).fill(2),
        nameTag: new TextEncoder().encode(`fixture-${name}-${id}`),
        signature: new Uint8Array(64).fill(3)
    };
}

/** Whether `id` reaches the root by its parents, as the database holds them now. */
async function reachesRoot(id: string): Promise<boolean> {
    const seen = new Set<string>();
    let at = id;
    while (at !== nodes.ROOT) {
        if (seen.has(at)) return false;
        seen.add(at);
        const row = await prisma.driveE2eeNode.findFirst({
            where: { id: at, userId: owner },
            select: { parentId: true }
        });
        if (!row) return false;
        at = row.parentId;
    }
    return true;
}

afterAll(async () => {
    await prisma.driveE2eeNode.deleteMany({ where: { userId: owner, id: { in: made } } });
    await prisma.$disconnect();
});

describe("an encrypted Drive tree changed from two devices at once", () => {
    it("a. two folders moved into each other at once: one lands, the other is a cycle, both reach the root", async () => {
        for (let round = 0; round < 10; round++) {
            const x = folder(nodes.ROOT, "x");
            const y = folder(nodes.ROOT, "y");
            expect(await nodes.createFolder(owner, x)).toBe("created");
            expect(await nodes.createFolder(owner, y)).toBe("created");
            const answers = await Promise.all([
                nodes.updateNode(owner, { ...x, parentId: y.id }),
                nodes.updateNode(owner, { ...y, parentId: x.id })
            ]);
            expect([...answers].sort(), `round ${round}`).toEqual(["cycle", "updated"]);
            expect(
                await reachesRoot(x.id),
                `round ${round}: the first folder reaches the root`
            ).toBe(true);
            expect(
                await reachesRoot(y.id),
                `round ${round}: the second folder reaches the root`
            ).toBe(true);
        }
    });

    it("b. a folder made inside a folder being deleted never outlives it", async () => {
        for (let round = 0; round < 10; round++) {
            const parent = folder(nodes.ROOT, "parent");
            expect(await nodes.createFolder(owner, parent)).toBe("created");
            const child = folder(parent.id, "child");
            const [created, removed] = await Promise.all([
                nodes.createFolder(owner, child),
                nodes.deleteNode(owner, parent.id)
            ]);
            expect(removed, `round ${round}`).toBe("deleted");
            expect(["created", "no-parent"], `round ${round}`).toContain(created);
            const left = await prisma.driveE2eeNode.count({
                where: { userId: owner, id: { in: [parent.id, child.id] } }
            });
            expect(left, `round ${round}: nothing of the deleted folder left`).toBe(0);
        }
    });
});
