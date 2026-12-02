/**
 * One game server that answers nothing does not hold a whole pass (BUG-0173).
 *
 * On 2026-11-30 every Game servers pass that sent a server a command stayed
 * "running" for thirty minutes and more, because one server's console never
 * attached and every command to it queued behind that forever. Pinned here at
 * the three places that let it happen: the pass gives each owner a bounded share (five minutes; two for one server)
 * and moves on; a server's console turn is released once it has been held too
 * long; and a console session that never attaches fails instead of leaving every
 * caller waiting on its opening.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { synced, routes } = vi.hoisted(() => ({ synced: [] as string[], routes: { synced: 0 } }));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/app-host", () => ({
    host: {
        appsCatalog: { isGameServerApp: () => true },
        cronOwners: { ownersWithApps: async () => ["hung", "fine"] },
        // A dashboard older than passes: no such area.
        get cronPass(): never {
            throw new Error('An app called "cronPass.passContext" the dashboard does not provide');
        }
    }
}));
vi.mock("@polaris-app/game-servers/src/lib/games-service", () => ({
    syncFirewallBans: async (ownerId: string) => {
        if (ownerId === "hung") return new Promise(() => undefined);
        synced.push(ownerId);
        return { servers: 1, banned: 2, kicked: 0, allowed: 0 };
    }
}));
vi.mock("@polaris-app/game-servers/src/lib/minecraft/router-service", () => ({
    syncMinecraftRoutes: async () => {
        routes.synced += 1;
    }
}));

const { gameJobTable } = await import("@polaris-app/game-servers/src/lib/games-jobs");
const { keyedTurns } = await import("@polaris-app/game-servers/src/lib/turns");
const { openRconSession, rconSessionPool } = await import(
    "@polaris-app/game-servers/src/lib/minecraft/rcon-session"
);

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("a pass over a fleet with one server that never answers", () => {
    it("gives that owner five minutes, then reaches everybody else", async () => {
        const firewall = gameJobTable().find((job) => job.key === "game-firewall");
        expect(firewall?.heavy).toBe(true);
        let result: unknown;
        const pass = firewall!.run().then((value) => (result = value));
        await vi.advanceTimersByTimeAsync(299_000);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1_000);
        await pass;
        expect(synced).toEqual(["fine"]);
        expect(routes.synced).toBe(1);
        expect(result).toEqual({ servers: 1, banned: 2, kicked: 0, allowed: 0 });
    });
});

describe("a server's turn", () => {
    it("is released once it has been held too long, and the next one runs", async () => {
        const inTurn = keyedTurns(60_000);
        const stuck = inTurn("server", () => new Promise(() => undefined));
        const failed = expect(stuck).rejects.toThrow();
        const next = inTurn("server", async () => "answered");
        await vi.advanceTimersByTimeAsync(60_000);
        await failed;
        await expect(next).resolves.toBe("answered");
    });

    it("never holds a key forever even when nobody names a bound", async () => {
        const inTurn = keyedTurns();
        const stuck = inTurn("server", () => new Promise(() => undefined));
        const failed = expect(stuck).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await failed;
        await expect(inTurn("server", async () => "after")).resolves.toBe("after");
    });
});

describe("a console session that never attaches", () => {
    it("fails within the connect time instead of waiting forever", async () => {
        const opening = openRconSession(() => new Promise(() => undefined));
        const failed = expect(opening).rejects.toThrow("did not connect in time");
        await vi.advanceTimersByTimeAsync(10_000);
        await failed;
    });

    it("is answered with null by the pool, so the command goes the one-shot way", async () => {
        const pool = rconSessionPool({ max: 4, idleMs: 60_000, backoffMs: 1_000, backoffMaxMs: 30_000 });
        const asked = pool.ask("server", "sig", () => new Promise(() => undefined), "list", 15_000);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(asked).resolves.toBeNull();
        pool.close("server");
    });
});
