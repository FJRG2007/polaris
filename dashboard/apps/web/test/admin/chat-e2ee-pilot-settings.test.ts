/**
 * The end-to-end encrypted chat test is set in Chat's settings (Polaris apps >
 * Chat > Settings), not under Security.
 *
 * Pinned: the first Chat settings screen draws it and Security no longer reads
 * it; its actions answer only an instance administrator, refuse a mode or a chat
 * id that is not one, write through the same pilot store (so an install keeps
 * its mode and its chosen chats), and say a refusal in the reader's words.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    admin: true,
    setSealedPilot: vi.fn(async (_mode: string) => "pilot" as string),
    removePilotChat: vi.fn(async (_id: string) => {}),
    recordAudit: vi.fn(async (_entry: unknown) => {})
}));

vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!state.admin) throw new Error("redirect:/home?denied=1");
        return { id: "admin-1", isAdmin: true };
    }
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: state.recordAudit }));
vi.mock("@/lib/chat/e2ee/pilot", () => {
    class SealedPilotRefusal extends Error {
        constructor(readonly reason: string) {
            super(reason);
        }
    }
    return { SealedPilotRefusal, setSealedPilot: state.setSealedPilot, removePilotChat: state.removePilotChat };
});

const pilot = await import("@/lib/chat/e2ee/pilot");
const { removePilotChatAction, setChatE2eeModeAction } =
    await import("@/app/(app)/admin/apps/[appId]/settings/_chat/e2ee-pilot-actions");

const CHAT = "3f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

beforeEach(() => {
    state.admin = true;
    state.setSealedPilot.mockClear();
    state.removePilotChat.mockClear();
    state.recordAudit.mockClear();
});

describe("the end-to-end encrypted chat test in Chat's settings", () => {
    it("is drawn by the first Chat settings screen, and no longer read by Security", async () => {
        const { readFileSync } = await import("node:fs");
        const { resolve } = await import("node:path");
        const chat = readFileSync(resolve("src/app/(app)/admin/apps/[appId]/settings/_chat/chat-settings.tsx"), "utf8");
        expect(chat).toContain("<ChatE2eePilotCard overview={await pilotOverview()} />");
        const security = ["data.ts", "loader.tsx"].map((file) =>
            readFileSync(resolve("src/app/(app)/admin/security", file), "utf8")
        );
        for (const source of security) expect(source).not.toMatch(/pilotOverview|ChatE2eePilotCard/);
    });

    it("changes the mode for an administrator, through the same store, and records it", async () => {
        expect(await setChatE2eeModeAction("pilot")).toEqual({ state: "pilot" });
        expect(state.setSealedPilot).toHaveBeenCalledWith("pilot");
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ actorId: "admin-1", action: "chat.e2ee.rollout" })
        );
    });

    it("refuses a mode that is not one", async () => {
        expect(await setChatE2eeModeAction("on")).toEqual({ error: "chat.e2ee.errors.failed" });
        expect(state.setSealedPilot).not.toHaveBeenCalled();
    });

    it("refuses anybody who is not an instance administrator", async () => {
        state.admin = false;
        await expect(setChatE2eeModeAction("pilot")).rejects.toThrow("redirect");
        await expect(removePilotChatAction(CHAT)).rejects.toThrow("redirect");
        expect(state.setSealedPilot).not.toHaveBeenCalled();
        expect(state.removePilotChat).not.toHaveBeenCalled();
    });

    it("takes a chat out by its id, and refuses anything that is not one", async () => {
        expect(await removePilotChatAction(CHAT)).toEqual({ ok: true });
        expect(state.removePilotChat).toHaveBeenCalledWith(CHAT);
        expect(await removePilotChatAction("not-a-chat")).toEqual({ error: "chat.e2ee.errors.notFound" });
        expect(state.removePilotChat).toHaveBeenCalledTimes(1);
    });

    it("says a refusal from the pilot in the reader's words", async () => {
        state.removePilotChat.mockRejectedValueOnce(new pilot.SealedPilotRefusal("sealedAlready" as never));
        expect(await removePilotChatAction(CHAT)).toEqual({ error: "chat.e2ee.errors.sealedAlready" });
    });
});
