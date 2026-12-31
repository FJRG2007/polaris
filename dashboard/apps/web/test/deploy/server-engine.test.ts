/**
 * Servers recorded as swarms that are none: put back to plain compose by what they
 * answer, and left alone when they say nothing or really run one.
 */

import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    hostId: string;
    proxyNetwork: string;
    runtime: string;
}

const state = vi.hoisted(() => ({ rows: [] as Row[], says: {} as Record<string, string | null> }));

vi.mock("@polaris/db", () => ({
    prisma: {
        deployTarget: {
            findMany: async () => state.rows.filter((row) => row.runtime === "swarm"),
            updateMany: async ({ where, data }: { where: { id: string }; data: { runtime: string } }) => {
                Object.assign(state.rows.find((row) => row.id === where.id)!, data);
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/deploy/server-space", () => ({
    onServer: async (id: string) => state.says[id] ?? null
}));

const { engineOf, engineQuestion, settleEngines } = await import("@/lib/deploy/server-engine");

const answer = (manager: string, scope = "local", service = "") =>
    `manager=${manager}\nscope=${scope}\nservice=${service}\n`;

beforeEach(() => {
    state.rows = ["a", "b", "c", "d"].map((id) => ({
        id,
        hostId: id,
        proxyNetwork: "polaris-proxy",
        runtime: "swarm"
    }));
    state.says = {};
});

describe("what a server answers", () => {
    it("is a swarm only when it manages one that can hold what Polaris deploys, or does", () => {
        expect(engineOf(answer("false"))).toBe("compose");
        expect(engineOf(answer("true"))).toBe("compose");
        expect(engineOf(answer("true", "swarm"))).toBe("swarm");
        expect(engineOf(answer("true", "local", "polaris-shop_web"))).toBe("swarm");
    });

    it("is nothing at all when it was not reached or its engine is down", () => {
        expect(engineOf(null)).toBeNull();
        expect(engineOf(answer("", ""))).toBeNull();
        expect(engineOf("permission denied")).toBeNull();
    });
});

it("asks in words a shell takes, and learns nothing where there is no engine", () => {
    const ask = (engine: string) =>
        spawnSync("sh", ["-c", `docker() { ${engine}; }; ${engineQuestion("polaris-proxy")}`], {
            windowsHide: true,
            encoding: "utf8"
        }).stdout;
    expect(engineOf(ask("return 127"))).toBeNull();
    const says = 'case "$1" in info) echo true;; network) echo swarm;; service) echo other; echo polaris-shop_web;; esac';
    expect(ask(says)).toBe(answer("true", "swarm", "polaris-shop_web"));
});

it("puts right those that are none, and asks the rest again another time", async () => {
    state.says = { a: answer("false"), b: answer("true", "swarm"), c: null, d: answer("true") };
    expect(await settleEngines()).toBe(2);
    expect(state.rows.map((row) => row.runtime)).toEqual(["compose", "swarm", "swarm", "compose"]);
    expect(await settleEngines()).toBe(0);
});
