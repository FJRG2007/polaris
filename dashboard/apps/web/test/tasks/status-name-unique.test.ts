/**
 * A space never holds two statuses with the same name.
 *
 * The dialog refuses a duplicate from the list it was drawn with; the server
 * refuses it from what is stored, so a second tab or a call that skipped the
 * dialog cannot add "done" beside "Done". Same words means the same name
 * whatever the case or the spaces around it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SPACE = "018f2b7a-0000-7000-8000-0000000000c1";

const stored = [
    { id: "s-open", name: "To do" },
    { id: "s-done", name: "Done" }
];
const findMany = vi.fn(async () => stored);
const findFirst = vi.fn(async () => ({ order: 2000 }));
const create = vi.fn(async () => ({ id: "made" }));
const updateMany = vi.fn(async () => ({ count: 1 }));

vi.mock("@polaris/db", () => ({
    prisma: { taskStatus: { findMany, findFirst, create, updateMany } }
}));

const { createStatus, updateStatus } = await import("../../src/lib/tasks/space-service");
const { TaskRefusal } = await import("../../src/lib/tasks/refusal");

beforeEach(() => vi.clearAllMocks());

describe("adding a status", () => {
    it("refuses a name the space already has, whatever its case or spaces", async () => {
        for (const name of ["Done", "done", "  DONE  "]) {
            const attempt = createStatus(SPACE, name, "closed", "#22c55e");
            await expect(attempt).rejects.toBeInstanceOf(TaskRefusal);
            await expect(createStatus(SPACE, name, "closed", "#22c55e")).rejects.toMatchObject({
                key: "refusals.statusNameTaken",
                message: "This space already has a status called Done"
            });
        }
        expect(create).not.toHaveBeenCalled();
        // Only this space's statuses are compared.
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: SPACE } }));
    });

    it("adds a name nobody in the space uses", async () => {
        await expect(createStatus(SPACE, "In review", "active", "#3b82f6")).resolves.toBe("made");
        expect(create).toHaveBeenCalledTimes(1);
    });
});

describe("renaming a status", () => {
    it("refuses the name of another status in the space", async () => {
        await expect(
            updateStatus(SPACE, "s-open", { name: " done", type: "open", color: "#64748b" })
        ).rejects.toMatchObject({ key: "refusals.statusNameTaken" });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it("lets a status keep its own name, or change only its case", async () => {
        await updateStatus(SPACE, "s-done", { name: "Done", type: "closed", color: "#22c55e" });
        await updateStatus(SPACE, "s-done", { name: "DONE", type: "closed", color: "#22c55e" });
        expect(updateMany).toHaveBeenCalledTimes(2);
    });
});
