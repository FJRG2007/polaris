/** Who may touch a picture, the limits, the versions and a canceled job. */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
    rows: [] as Record<string, unknown>[],
    usage: [] as Record<string, unknown>[],
    linked: [] as unknown[],
    dropped: [] as string[],
    held: new Map<string, string>([["xai", "own"]]),
    requests: 0,
    cancelDuring: false,
    rule: (text: string): string => text
}));

const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, value]) => {
        if (value && typeof value === "object" && "not" in value) {
            return row[key] !== (value as Row).not;
        }
        if (value instanceof Object && "lt" in value) {
            return (row[key] as Date) < ((value as Row).lt as Date);
        }
        return row[key] === value;
    });

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        polarMedia: {
            create: async ({ data }: { data: Row }) => {
                const row = { createdAt: new Date(), updatedAt: new Date(), ...data };
                state.rows.push(row);
                return row;
            },
            findFirst: async ({ where }: { where: Row }) =>
                state.rows.find((row) => matches(row, where)) ?? null,
            findMany: async ({ where }: { where: Row }) =>
                state.rows.filter((row) => matches(row, where)),
            count: async ({ where }: { where: Row }) =>
                state.rows.filter((row) => matches(row, where)).length,
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const found = state.rows.filter((row) => matches(row, where));
                for (const row of found) Object.assign(row, data);
                return { count: found.length };
            },
            deleteMany: async () => ({ count: 0 })
        },
        polarMediaSetting: { findUnique: async () => null },
        polarThread: {
            findFirst: async ({ where }: { where: Row }) =>
                where.userId === "me" && where.id === "mine" ? { id: "mine" } : null
        },
        polarAttachment: {
            updateMany: async (args: unknown) => void state.linked.push(args),
            findMany: async ({ where }: { where: Row }) => [{ id: where.id }],
            findFirst: async () => null
        }
    }
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/polar/rules/guard", () => ({
    guardTexts: async (_input: unknown, texts: string[]) => texts.map(state.rule)
}));
vi.mock("@/lib/polar/usage", () => ({
    polarLimitReached: async () => null,
    recordPolarUsage: async (row: Row) => void state.usage.push(row)
}));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true }),
    polarKeySources: async () => state.held,
    polarCredentialFor: async () => ({ secret: "k", source: "own" })
}));
vi.mock("@/lib/polar/attachments", () => ({
    storePolarAttachment: async () => ({ id: `file-${state.rows.length}` }),
    readPolarAttachment: async () => ({
        mediaType: "image/png",
        body: new Response("x").body
    }),
    discardPolarAttachments: async (files: { id: string }[]) =>
        void state.dropped.push(...files.map((file) => file.id))
}));
vi.mock("@/lib/polar/media/providers", async (original) => ({
    ...(await original<typeof import("@/lib/polar/media/providers")>()),
    requestImage: async () => {
        state.requests++;
        if (state.cancelDuring) state.rows.at(-1)!.status = "cancelled";
        return { bytes: new Uint8Array([1]), mediaType: "image/png", costUsd: null };
    }
}));

import * as service from "@/lib/polar/media/service";
import { blocked } from "@/lib/polar/rules/errors";
import { shownOnCard } from "@/lib/polar/media/shared";

const me = { userId: "me" };
const make = (threadId: string | null = "mine") =>
    service.generatePicture(me, { prompt: "a fox", model: null, aspect: null, threadId });

beforeEach(() => {
    state.rows.length = 0;
    state.usage.length = 0;
    state.linked.length = 0;
    state.dropped.length = 0;
    state.requests = 0;
    state.cancelDuring = false;
    state.rule = (text) => text;
});

describe("making a picture", () => {
    it("stores it in the person's chat and records what it cost", async () => {
        const item = await make();
        expect(item.status).toBe("done");
        expect(item.url).toBe("/api/polar/attachments/file-1");
        expect(state.linked).toHaveLength(1);
        expect(state.usage[0]).toMatchObject({ userId: "me", usage: { costUsd: 0.04 } });
    });

    it("never files it under a chat that is not theirs", async () => {
        await make("someone-elses");
        expect(state.linked).toHaveLength(0);
    });

    it("refuses without a key, before asking anybody", async () => {
        state.held = new Map();
        await expect(make()).rejects.toMatchObject({ code: "no_model" });
        expect(state.requests).toBe(0);
        state.held = new Map([["xai", "own"]]);
    });

    it("sends the words as the AI rules leave them, and nothing they stop", async () => {
        state.rule = (text) => text.replace("a fox", "[ANIMAL_1]");
        expect((await make()).prompt).toBe("[ANIMAL_1]");
        state.rule = () => {
            throw blocked({ id: "r", name: "Animals", definition: { message: "" } });
        };
        await expect(make()).rejects.toMatchObject({ code: "rule" });
        expect(state.requests).toBe(1);
    });

    it("stops at the number that may run at once", async () => {
        for (let at = 0; at < 4; at++) {
            state.rows.push({ userId: "me", kind: "image", status: "running" });
        }
        await expect(make()).rejects.toMatchObject({ code: "busy_jobs" });
    });

    it("keeps nothing of a job cancelled while it was made", async () => {
        state.cancelDuring = true;
        const item = await make();
        expect(item.status).toBe("cancelled");
        expect(state.dropped).toHaveLength(1);
    });
});

describe("versions", () => {
    it("adds an edit as the newest of its chain", async () => {
        const first = await make();
        const second = await service.editPicture(me, first.id, { prompt: "a hat", model: null });
        expect(second.rootId).toBe(first.id);
        expect(second.parentId).toBe(first.id);
        expect(state.rows.map((row) => row.head)).toEqual([false, true]);
    });

    it("answers somebody else's picture as one that does not exist", async () => {
        const item = await make();
        const other = { userId: "them" };
        await expect(
            service.editPicture(other, item.id, { prompt: "x", model: null })
        ).rejects.toMatchObject({ code: "not_found" });
        await expect(service.mediaDetail("them", item.id)).rejects.toMatchObject({
            code: "not_found"
        });
        await expect(service.cancelMedia("them", item.id)).rejects.toMatchObject({
            code: "not_found"
        });
    });

    it("refuses a mask of another size than the picture", async () => {
        const item = await make();
        const header = (width: number) => {
            const bytes = Buffer.alloc(24);
            bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
            bytes.writeUInt32BE(width, 16);
            bytes.writeUInt32BE(10, 20);
            return bytes.toString("base64");
        };
        await expect(
            service.editPicture(me, item.id, {
                prompt: "x",
                model: null,
                base: header(10),
                mask: header(11)
            })
        ).rejects.toMatchObject({ code: "invalid" });
    });
});

describe("what an answer's card shows", () => {
    it("follows the editor's versions, not another answer's", async () => {
        const first = await make();
        await service.editPicture(me, first.id, { prompt: "a", model: null, inChat: true });
        const detail = await service.mediaDetail("me", first.id);
        expect(shownOnCard(detail.item, detail.versions).id).toBe(first.id);
        const own = await service.editPicture(me, first.id, { prompt: "b", model: null });
        const after = await service.mediaDetail("me", first.id);
        expect(shownOnCard(after.item, after.versions).id).toBe(own.id);
    });
});

describe("a job nobody is running any more", () => {
    it("is marked as interrupted when it cannot be taken up", async () => {
        state.rows.push({
            id: "v",
            userId: "me",
            kind: "video",
            status: "running",
            providerJobId: null,
            createdAt: new Date(0),
            updatedAt: new Date(0)
        });
        expect(await service.sweepMediaJobs()).toEqual({ resumed: 0, dropped: 1 });
        expect(state.rows[0]).toMatchObject({ status: "failed", failure: "interrupted" });
    });
});
