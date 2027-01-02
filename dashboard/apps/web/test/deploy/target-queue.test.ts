/**
 * The line of deploys on a server: what runs beside what, in which order, and how
 * many at once. Restarting every service used to take as long as restarting them one
 * after another, with the server idle.
 */

import { describe, expect, it } from "vitest";
import { lanesFor } from "@/lib/deploy/lanes-rule";
import { TargetQueue, type Beside } from "@/lib/deploy/target-queue";

const service = (id: string, environmentId = "env"): Beside => ({ id, environmentId, database: false });
const database = (id: string, environmentId = "env"): Beside => ({ id, environmentId, database: true });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Jobs that run until told to finish, and what is running at any moment. */
function bench(room: () => number | Promise<number>) {
    const queue = new TargetQueue(async () => room());
    const running = new Map<string, () => void>();
    const started: string[] = [];
    return {
        started,
        running: () => [...running.keys()].sort(),
        add: (name: string, beside: Beside | null, target = "server") =>
            queue.enqueue(
                target,
                () =>
                    new Promise<void>((resolve) => {
                        started.push(name);
                        running.set(name, resolve);
                    }),
                beside
            ),
        finish: async (name: string) => {
            running.get(name)?.();
            running.delete(name);
            await settle();
        }
    };
}

describe("the line of deploys on a server", () => {
    it("starts as many at once as there is room for, and the next as one ends", async () => {
        const line = bench(() => 3);
        for (const name of ["a", "b", "c", "d", "e"]) line.add(name, service(name));
        await settle();
        expect(line.running()).toEqual(["a", "b", "c"]);
        await line.finish("b");
        expect(line.running()).toEqual(["a", "c", "d"]);
    });

    it("gives a build the server to itself, and lets nothing overtake it", async () => {
        const line = bench(() => 8);
        line.add("a", service("a"));
        line.add("build", null);
        line.add("b", service("b"));
        await settle();
        expect(line.running()).toEqual(["a"]);
        await line.finish("a");
        expect(line.running()).toEqual(["build"]);
        await line.finish("build");
        expect(line.running()).toEqual(["b"]);
    });

    it("never runs two deploys of one service together, and keeps their order", async () => {
        const line = bench(() => 8);
        line.add("first", service("a"));
        line.add("second", service("a"));
        line.add("other", service("b"));
        await settle();
        expect(line.running()).toEqual(["first", "other"]);
        await line.finish("first");
        expect(line.running()).toEqual(["other", "second"]);
    });

    it("keeps a service behind the database of its environment, and not behind another's", async () => {
        const line = bench(() => 8);
        line.add("postgres", database("db"));
        line.add("web", service("web"));
        line.add("blog", service("blog", "elsewhere"));
        await settle();
        expect(line.running()).toEqual(["blog", "postgres"]);
        await line.finish("postgres");
        expect(line.running()).toEqual(["blog", "web"]);
    });

    it("goes one at a time on a server that cannot be read, and never stops", async () => {
        const line = bench(() => Promise.reject(new Error("unreachable")));
        line.add("a", service("a"));
        line.add("b", service("b"));
        await settle();
        expect(line.running()).toEqual(["a"]);
        await line.finish("a");
        expect(line.running()).toEqual(["b"]);
    });

    it("goes on after one that failed, and keeps servers apart", async () => {
        const queue = new TargetQueue(async () => 1);
        const ran: string[] = [];
        queue.enqueue("one", async () => {
            throw new Error("broken");
        });
        queue.enqueue("one", async () => void ran.push("after"));
        queue.enqueue("two", async () => void ran.push("other server"));
        await settle();
        expect(ran.sort()).toEqual(["after", "other server"]);
    });

    it("does not miss one that ends while the server is being asked", async () => {
        let answer: (room: number) => void = () => undefined;
        const line = bench(() => new Promise<number>((resolve) => (answer = resolve)));
        line.add("a", service("a"));
        line.add("b", service("b"));
        await settle();
        await line.finish("a");
        answer(1);
        await settle();
        expect(line.running()).toEqual(["b"]);
    });
});

describe("how many at once", () => {
    const memory = (totalGb: number, freeGb: number) =>
        `MemTotal:       ${totalGb * 1024 * 1024} kB\nMemFree:         1 kB\nMemAvailable:   ${freeGb * 1024 * 1024} kB\n`;

    it("follows the processors and the memory to spare, up to a limit", () => {
        expect(lanesFor(8, memory(16, 10))).toBe(4);
        expect(lanesFor(64, memory(256, 200))).toBe(8);
        expect(lanesFor(8, memory(4, 1.5))).toBe(2);
    });

    it("is one on a full server, or one that did not answer", () => {
        expect(lanesFor(8, memory(4, 0.3))).toBe(1);
        expect(lanesFor(1, memory(1, 0.9))).toBe(1);
        expect(lanesFor(Number.NaN, "")).toBe(1);
    });
});
