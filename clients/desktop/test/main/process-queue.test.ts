import { describe, expect, it } from "vitest";
import { processQueue } from "@/main/process-queue";

/** A task that starts when called and finishes when `finish` is called. */
function held(started: number[], id: number): { task: () => Promise<number>; finish: () => void; } {
    let finish = () => {};
    const task = () => {
        started.push(id);
        return new Promise<number>((resolve) => {
            finish = () => resolve(id);
        });
    };
    return { task, finish: () => finish() };
}

describe("processQueue", () => {
    it("starts at most `limit` tasks in the same turn, the rest as earlier ones finish", async () => {
        const queue = processQueue(2);
        const started: number[] = [];
        const tasks = Array.from({ length: 5 }, (_, id) => held(started, id));
        const results = tasks.map((entry) => queue(entry.task));
        expect(started).toEqual([0, 1]);
        tasks[0]!.finish();
        await results[0];
        await Promise.resolve();
        expect(started).toEqual([0, 1, 2]);
        for (const entry of tasks.slice(1)) {
            entry.finish();
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(await Promise.all(results)).toEqual([0, 1, 2, 3, 4]);
        expect(started).toEqual([0, 1, 2, 3, 4]);
    });

    it("frees its slot when a task throws or rejects", async () => {
        const queue = processQueue(1);
        await expect(queue(() => { throw new Error("thrown"); })).rejects.toThrow("thrown");
        await expect(queue(() => Promise.reject(new Error("rejected")))).rejects.toThrow("rejected");
        await expect(queue(async () => "after")).resolves.toBe("after");
    });
});
