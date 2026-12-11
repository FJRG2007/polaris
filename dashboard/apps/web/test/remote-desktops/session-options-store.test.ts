/**
 * Where connect options are kept: a computer's own row wins over the person's
 * default, which wins over the code's defaults; saving updates the row in place,
 * a new default clears this computer's own choice, and a computer the person
 * may not open is refused before anything is read or written.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PC = "0190b9f6-0000-7000-8000-0000000000a1";
const user = { id: "u1", isAdmin: false } as never;

const state = vi.hoisted(() => ({ allowed: true, rows: [] as { id: string; userId: string; computerId: string | null; options: unknown; updatedAt: number }[], seq: 0 }));

vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn() } } }));
vi.mock("@polaris-app/remote-desktops/src/lib/i18n", () => ({ remoteDesktopsT: vi.fn() }));
vi.mock("@polaris-app/remote-desktops/src/lib/own-permission", () => ({ own: (key: string) => key }));
vi.mock("@polaris-app/remote-desktops/src/lib/computers", () => ({ mayConnect: vi.fn(async () => state.allowed) }));
vi.mock("@polaris/db", () => {
    const match = (where: { userId: string; computerId: string | null }) => (row: (typeof state.rows)[number]) => row.userId === where.userId && row.computerId === where.computerId;
    return {
        prisma: {
            remoteSessionPreference: {
                findFirst: vi.fn(async ({ where }) => state.rows.filter(match(where)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null),
                update: vi.fn(async ({ where, data }) => Object.assign(state.rows.find((row) => row.id === where.id)!, data, { updatedAt: ++state.seq })),
                create: vi.fn(async ({ data }) => void state.rows.push({ id: `r${++state.seq}`, updatedAt: state.seq, ...data })),
                deleteMany: vi.fn(async ({ where }) => void (state.rows = state.rows.filter((row) => !match(where)(row))))
            }
        }
    };
});

import { loadSessionOptions, saveSessionOptions } from "@polaris-app/remote-desktops/src/lib/session-options";
import { DEFAULT_SESSION_OPTIONS } from "@polaris-app/remote-desktops/src/model/session-options";

beforeEach(() => {
    state.allowed = true;
    state.rows = [];
});

describe("stored session options", () => {
    it("falls back computer -> default -> code", async () => {
        expect(await loadSessionOptions(user, PC)).toEqual({ options: DEFAULT_SESSION_OPTIONS, source: "none" });
        await saveSessionOptions(user, { computerId: PC, scope: "default", options: { ...DEFAULT_SESSION_OPTIONS, volume: 40 } });
        expect(await loadSessionOptions(user, PC)).toMatchObject({ options: { volume: 40 }, source: "default" });
        await saveSessionOptions(user, { computerId: PC, scope: "computer", options: { ...DEFAULT_SESSION_OPTIONS, audio: "off" } });
        expect(await loadSessionOptions(user, PC)).toMatchObject({ options: { audio: "off", volume: 80 }, source: "computer" });
    });

    it("updates in place, and a new default clears this computer's own row", async () => {
        await saveSessionOptions(user, { computerId: PC, scope: "computer", options: DEFAULT_SESSION_OPTIONS });
        await saveSessionOptions(user, { computerId: PC, scope: "computer", options: { ...DEFAULT_SESSION_OPTIONS, clipboard: false } });
        expect(state.rows).toHaveLength(1);
        await saveSessionOptions(user, { computerId: PC, scope: "default", options: DEFAULT_SESSION_OPTIONS });
        expect(state.rows.map((row) => row.computerId)).toEqual([null]);
    });

    it("reads a stale row field by field", async () => {
        state.rows.push({ id: "x", userId: "u1", computerId: PC, options: { volume: 12, audio: "remote" }, updatedAt: 1 });
        expect((await loadSessionOptions(user, PC)).options).toEqual({ ...DEFAULT_SESSION_OPTIONS, volume: 12 });
    });

    it("refuses a computer the person may not open", async () => {
        state.allowed = false;
        await expect(loadSessionOptions(user, PC)).rejects.toThrow();
        await expect(saveSessionOptions(user, { computerId: PC, scope: "computer", options: DEFAULT_SESSION_OPTIONS })).rejects.toThrow();
        expect(state.rows).toEqual([]);
    });
});
