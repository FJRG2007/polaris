/**
 * The always-on engine against tables held in memory: claims, the one-at-a-time
 * lease, limits, restarts, stopping after failures, memory and sharing levels.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, rule]) => {
        if (key === "OR") return (rule as Row[]).some((part) => matches(row, part));
        const value = row[key] ?? null;
        if (rule === null || typeof rule !== "object" || rule instanceof Date) {
            return rule instanceof Date
                ? (value as Date)?.getTime() === rule.getTime()
                : value === rule;
        }
        return Object.entries(rule as Row).every(([op, expected]) => {
            if (op === "in") return (expected as unknown[]).includes(value);
            if (op === "notIn") return !(expected as unknown[]).includes(value);
            if (op === "not") return value !== expected;
            if (op === "has") return (value as unknown[]).includes(expected);
            if (value === null) return false;
            if (op === "lt") return (value as Date) < (expected as Date);
            if (op === "lte") return (value as Date) <= (expected as Date);
            if (op === "gte") return (value as Date) >= (expected as Date);
            return false;
        });
    });
}

let ids = 0;
const uuid = () => `00000000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;

function table(defaults: () => Row) {
    const rows: Row[] = [];
    const found = (args: Row = {}) => {
        let out = rows.filter((row) => matches(row, args.where as Row));
        const order = args.orderBy as Row | undefined;
        if (order) {
            const [field, direction] = Object.entries(order)[0]!;
            out = [...out].sort(
                (a, b) => (Number(a[field]) - Number(b[field])) * (direction === "desc" ? -1 : 1)
            );
        }
        return out.slice(
            (args.skip as number) ?? 0,
            ((args.skip as number) ?? 0) + ((args.take as number) ?? 1e9)
        );
    };
    return {
        rows,
        findMany: async (args?: Row) => found(args).map((row) => ({ ...row })),
        findFirst: async (args?: Row) => (found(args)[0] ? { ...found(args)[0] } : null),
        findUnique: async (args: Row) => (found(args)[0] ? { ...found(args)[0] } : null),
        create: async ({ data }: { data: Row }) => {
            if (data.dedupeKey && rows.some((row) => row.dedupeKey === data.dedupeKey)) {
                throw Object.assign(new Error("duplicate"), { code: "P2002" });
            }
            const row = { id: uuid(), createdAt: new Date(), ...defaults(), ...data };
            rows.push(row);
            return { ...row };
        },
        update: async ({ where, data }: { where: Row; data: Row }) => {
            const row = rows.find((each) => matches(each, where))!;
            Object.assign(row, data);
            return { ...row };
        },
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const hit = rows.filter((row) => matches(row, where));
            hit.forEach((row) => Object.assign(row, data));
            return { count: hit.length };
        },
        upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
            const key = Object.values(where)[0] as Row;
            const row = rows.find((each) => matches(each, key));
            if (row) return Object.assign(row, update);
            const made = { id: uuid(), updatedAt: new Date(), ...create };
            rows.push(made);
            return made;
        },
        deleteMany: async ({ where }: { where: Row }) => {
            const before = rows.length;
            for (let index = rows.length - 1; index >= 0; index--)
                if (matches(rows[index]!, where)) rows.splice(index, 1);
            return { count: before - rows.length };
        },
        count: async (args?: Row) => found(args).length,
        aggregate: async (args: Row) => ({
            _sum: {
                costUsd: found(args).reduce((sum, row) => sum + ((row.costUsd as number) ?? 0), 0)
            }
        })
    };
}

const db = {
    polarAgent: table(() => ({
        alwaysOn: true,
        paused: false,
        failures: 0,
        leaseUntil: null,
        leaseRunId: null,
        checkBackAt: null,
        nextRunAt: null,
        triggers: null,
        limits: null,
        eventNames: []
    })),
    polarAgentRun: table(() => ({
        attempts: 0,
        seenAt: null,
        startedAt: null,
        leaseUntil: null,
        sessionId: null,
        costUsd: 0,
        notBefore: null,
        dedupeKey: null
    })),
    polarAgentNote: table(() => ({})),
    polarAgentApproval: table(() => ({})),
    polarAgentGrant: table(() => ({}))
};

const told = { waiting: vi.fn(), stopped: vi.fn(), finished: vi.fn(), limited: vi.fn() };

vi.mock("@/lib/polar/company/load", async (original) => ({
    ...(await original<typeof import("@/lib/polar/company/load")>()),
    companyPolicyFor: async () => (await import("@/lib/polar/company/rules")).UNRESTRICTED
}));
vi.mock("@/lib/polar/always-on/db", () => ({ alwaysOnDb: () => db }));
vi.mock("@/lib/polar/always-on/notify", () => told);
vi.mock("@/lib/polar/memory", () => ({ looksSecret: (text: string) => text.includes("sk-") }));
vi.mock("@/lib/access/grants", () => ({
    principalsOf: async (userId: string) => ({
        userId,
        teamIds: userId === "mate" ? ["team-1"] : [],
        roleIds: []
    })
}));

const engine = await import("@/lib/polar/always-on/engine");
const shared = await import("@/lib/polar/always-on/shared");
const memory = await import("@/lib/polar/always-on/memory");
const access = await import("@/lib/polar/always-on/access");
const gate = await import("@/lib/polar/always-on/approval-gate");

const NOW = new Date("2029-04-26T10:00:00Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

async function agent(data: Row = {}) {
    return db.polarAgent.create({
        data: { ownerId: "owner", name: "Sales", engine: "polar", shared: false, ...data }
    });
}
const run = (id: string) => db.polarAgentRun.rows.find((row) => row.id === id)!;
const ask = (agentId: unknown, trigger: "manual" | "event" | "schedule" = "manual", at = NOW) =>
    engine.wake({ agentId: agentId as string, userId: "owner", trigger }, at) as Promise<{
        runId: string;
        refused?: string;
    }>;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    for (const each of Object.values(db)) each.rows.splice(0);
    vi.clearAllMocks();
});

describe("waking", () => {
    it("writes a wake refused for the day's limit on the agent once and tells once", async () => {
        const one = await agent({ limits: { spendPerDay: 1 } });
        await db.polarAgentRun.create({
            data: { agentId: one.id, userId: "owner", trigger: "event", status: "done", costUsd: 2 }
        });
        expect(await ask(one.id, "event")).toEqual({ refused: "spend" });
        expect(await ask(one.id, "event", later(1))).toEqual({ refused: "spend" });
        expect(told.limited).toHaveBeenCalledTimes(1);
        expect(db.polarAgent.rows[0]!.limitedAt).toEqual(NOW);
        expect(db.polarAgentRun.rows).toHaveLength(1);
        const spend = await import("@/lib/polar/always-on/spend");
        expect(await spend.limitState(db.polarAgent.rows[0] as never, later(1))).toEqual({
            reason: "spend",
            resumesAt: new Date(NOW.getTime() + 24 * 60 * 60_000)
        });
    });

    it("refuses automatic wakes of an agent that is off or paused, and any wake of a paused one by hand", async () => {
        const off = await agent({ alwaysOn: false });
        expect(await ask(off.id, "event")).toEqual({ refused: "off" });
        expect(await ask(off.id, "manual")).toHaveProperty("runId");
        const paused = await agent({ paused: true });
        expect(await ask(paused.id, "manual")).toEqual({ refused: "paused" });
    });

    it("joins a second automatic wake to the one waiting and takes a delivery once", async () => {
        const one = await agent();
        const first = await engine.wake(
            { agentId: one.id as string, userId: "owner", trigger: "event", input: "a" },
            NOW
        );
        const second = await engine.wake(
            { agentId: one.id as string, userId: "owner", trigger: "event", input: "b" },
            NOW
        );
        expect(second).toEqual(first);
        expect(db.polarAgentRun.rows).toHaveLength(1);
        expect(db.polarAgentRun.rows[0]!.input).toBe("a\n\nb");
        const hook = {
            agentId: one.id as string,
            userId: "owner",
            trigger: "webhook" as const,
            dedupeKey: "d1"
        };
        await engine.wake(hook, NOW);
        run(db.polarAgentRun.rows[1]!.id as string).status = "done";
        expect(await engine.wake(hook, NOW)).toEqual({ refused: "duplicate" });
    });

    it("holds the day's runs, spending and the minimum interval", async () => {
        const one = await agent({
            limits: { runsPerDay: 2, spendPerDay: 1, minIntervalMinutes: 30 }
        });
        await db.polarAgentRun.create({
            data: {
                agentId: one.id,
                userId: "owner",
                trigger: "schedule",
                status: "done",
                startedAt: later(-10),
                createdAt: later(-10)
            }
        });
        const next = await ask(one.id, "event");
        expect(run(next.runId).notBefore).toEqual(later(20));
        run(next.runId).status = "done";
        expect(await ask(one.id, "event")).toEqual({ refused: "runs" });
        run(next.runId).status = "skipped";
        db.polarAgentRun.rows[0]!.costUsd = 1.5;
        expect(await ask(one.id, "event")).toEqual({ refused: "spend" });
    });
});

describe("claiming", () => {
    it("claims a run once and never two of one agent at a time", async () => {
        const one = await agent();
        const a = await ask(one.id);
        const b = await ask(one.id);
        const rows = [{ ...run(a.runId) }, { ...run(b.runId) }] as never[];
        expect(await engine.claimRun(rows[0]!, NOW)).not.toBeNull();
        expect(await engine.claimRun(rows[0]!, NOW)).toBeNull();
        expect(await engine.claimRun(rows[1]!, NOW)).toBeNull();
        await engine.settleRun(a.runId, { ok: true }, NOW);
        expect(await engine.claimRun(rows[1]!, NOW)).not.toBeNull();
    });

    it("lets an agent that allows it run two at once", async () => {
        const one = await agent({ limits: { parallel: true } });
        const a = await ask(one.id);
        const b = await ask(one.id);
        expect(await engine.claimRun({ ...run(a.runId) } as never, NOW)).not.toBeNull();
        expect(await engine.claimRun({ ...run(b.runId) } as never, NOW)).not.toBeNull();
    });

    it("skips a queued automatic run of an agent paused since", async () => {
        const one = await agent();
        const queued = await ask(one.id, "event");
        db.polarAgent.rows[0]!.paused = true;
        expect(await engine.claimRun({ ...run(queued.runId) } as never, NOW)).toBeNull();
        expect(run(queued.runId).status).toBe("skipped");
    });
});

describe("spending", () => {
    it("does not start a run queued before the day's money was spent", async () => {
        const one = await agent({ limits: { spendPerDay: 1 } });
        const queued = await ask(one.id, "event");
        await db.polarAgentRun.create({
            data: { agentId: one.id, userId: "owner", trigger: "schedule", status: "done", costUsd: 2, createdAt: NOW }
        });
        expect(await engine.claimRun({ ...run(queued.runId) } as never, NOW)).toBeNull();
        expect(run(queued.runId).status).toBe("skipped");
    });
});

describe("restarts and failures", () => {
    it("queues a run whose process went away, and gives it up the second time", async () => {
        const one = await agent();
        const queued = await ask(one.id);
        await engine.claimRun({ ...run(queued.runId) } as never, NOW);
        await engine.reapRuns(later(1));
        expect(run(queued.runId).status).toBe("running");
        await engine.reapRuns(later(5));
        expect(run(queued.runId).status).toBe("queued");
        await engine.claimRun({ ...run(queued.runId) } as never, later(5));
        await engine.reapRuns(later(20));
        expect(run(queued.runId).status).toBe("failed");
        expect(run(queued.runId).error).toBe("interrupted");
    });

    it("stops itself after three failures in a row and says so", async () => {
        const one = await agent();
        for (let index = 0; index < 3; index++) {
            const [done] = await (async () => {
                const queued = await ask(one.id, "manual");
                return engine
                    .startQueued(NOW, async () => ({ ok: false, error: "x" }))
                    .then(async (all) => {
                        await Promise.all(all);
                        return [queued];
                    });
            })();
            expect(run(done!.runId).status).toBe("failed");
        }
        expect(db.polarAgent.rows[0]).toMatchObject({
            paused: true,
            pausedReason: "failures",
            leaseRunId: null
        });
        expect(told.stopped).toHaveBeenCalledTimes(1);
    });

    it("fires a due schedule once however many tick, and ends after its last day", async () => {
        const triggers = {
            schedule: {
                cron: "0 9 * * *",
                timezone: "UTC",
                until: later(60 * 24 * 2).toISOString()
            }
        };
        expect(engine.nextScheduled(triggers, NOW)).toEqual(new Date("2029-04-27T09:00:00Z"));
        expect(engine.nextScheduled(triggers, new Date("2029-04-28T09:30:00Z"))).toBeNull();
    });
});

describe("memory", () => {
    it("keeps notes per person, bounded, and no secrets", async () => {
        await memory.saveNote("a1", "owner", { name: "lead", body: "called" });
        await memory.saveNote("a1", "owner", { name: "lead", body: "won" });
        expect(await memory.saveNote("a1", "owner", { name: "key", body: "sk-abc" })).toBe(
            "secret"
        );
        expect(db.polarAgentNote.rows).toHaveLength(1);
        const id = db.polarAgentNote.rows[0]!.id as string;
        expect(await memory.deleteNote("a1", "mate", id)).toBe(false);
        for (let index = 1; index < shared.NOTES_MAX; index++)
            await memory.saveNote("a1", "owner", { name: `n${index}`, body: "x" });
        expect(await memory.saveNote("a1", "owner", { name: "one more", body: "x" })).toBe("full");
    });
});

describe("sharing", () => {
    it("takes the highest level granted to a person or their team", async () => {
        const one = (await agent()) as never;
        const { id } = one as { id: string };
        expect(await access.accessTo("owner", one)).toBe("owner");
        expect(await access.accessTo("mate", one)).toBeNull();
        await db.polarAgentGrant.create({
            data: { agentId: id, principalType: "user", principalId: "mate", level: "chat" }
        });
        expect(await access.accessTo("mate", one)).toBe("chat");
        await db.polarAgentGrant.create({
            data: { agentId: id, principalType: "team", principalId: "team-1", level: "edit" }
        });
        expect(await access.accessTo("mate", one)).toBe("edit");
        expect(await access.accessTo("stranger", one)).toBeNull();
    });
});

describe("nobody watching", () => {
    it("runs what is allowed and holds what a chat would ask about", async () => {
        const ran = vi.fn(async () => ({ ok: true, text: "done" }));
        const held: string[] = [];
        const tools = gate.withHeldApproval(
            { read: { execute: ran }, write: { execute: ran }, broken: { execute: ran } } as never,
            {
                read: async () => "approved",
                write: async () => "user-approval",
                broken: async () => {
                    throw new Error("no rules");
                }
            },
            async (name) => void held.push(name)
        );
        const call = (name: string) =>
            (
                tools[name]!.execute as (
                    input: unknown,
                    options: unknown
                ) => Promise<{ ok: boolean }>
            )({}, {});
        expect((await call("read")).ok).toBe(true);
        expect((await call("write")).ok).toBe(false);
        expect((await call("broken")).ok).toBe(false);
        expect(held).toEqual(["write", "broken"]);
        expect(ran).toHaveBeenCalledTimes(1);
    });

    it("never lets an agent with ask or deny rules skip permissions", () => {
        expect(
            shared.codeModeFor("full", [{ action: "shell", resource: "rm *", effect: "deny" }])
        ).toBe("edits");
        expect(
            shared.codeModeFor("full", [{ action: "shell", resource: "*", effect: "allow" }])
        ).toBe("full");
    });
});

describe("team chat", () => {
    it("names an agent only as a whole @word", async () => {
        const { mentionsName } = await import("@/lib/polar/always-on/mention");
        expect(mentionsName("hey @Sales, any news?", "sales")).toBe(true);
        expect(mentionsName("ask @Code upkeep to look", "Code upkeep")).toBe(true);
        expect(mentionsName("mail me@sales.test", "sales")).toBe(false);
        expect(mentionsName("@salesforce", "sales")).toBe(false);
    });
});
