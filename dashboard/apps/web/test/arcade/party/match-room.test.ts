/** A match's conversation: who the server puts in it, and when it ends. */

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ user: null as null | { id: string; name: string } }));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: async () => {
                if (!state.user) throw new Error("redirect");
                return state.user;
            },
            requirePermission: async () => state.user,
            sessionCan: async () => true
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }
    }
}));

import * as store from "../../../../arcade/src/lib/party/match-store";
import { POST as join } from "../../../../arcade/src/routes/api/arcade/party/[code]/join/route";

function rooms() {
    return {
        open: vi.fn(async (_code: string, _ids: readonly string[]) => "room-1"),
        add: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
    };
}

function opened(chat: store.MatchRooms, guests = false) {
    const match = store.openMatch({
        kind: "three",
        ownerId: "owner",
        quiz: null,
        guests,
        playAs: null,
        rooms: chat
    })!;
    const events: store.PartyEvent[] = [];
    store.watchMatch(
        match.code,
        match.token,
        (event) => events.push(event),
        () => undefined
    );
    const room = () => events.filter((event) => event.type === "room").at(-1);
    return { ...match, room };
}

const seat = (code: string, name: string, userId?: string) =>
    (store.joinByCode(code, name, userId) as { token: string }).token;

afterEach(() => {
    store.resetMatches();
    state.user = null;
});

describe("a match's conversation", () => {
    it("opens when a second account is seated and follows the seats", async () => {
        const chat = rooms();
        const { code, token, room } = opened(chat);
        expect(room()).toEqual({ type: "room", guests: false, channelId: null });
        seat(code, "Ana", "ana");
        await store.roomSettled(code);
        expect(chat.open).toHaveBeenCalledWith(code, ["owner", "ana"]);
        expect(room()).toEqual({ type: "room", guests: false, channelId: "room-1" });
        const ben = seat(code, "Ben", "ben");
        await store.roomSettled(code);
        expect(chat.add).toHaveBeenCalledWith("room-1", "ben");
        expect(store.actInMatch(code, ben, { type: "leave" })).toBe("ok");
        await store.roomSettled(code);
        expect(chat.remove).toHaveBeenCalledWith("room-1", "ben");
        store.closeMatch(code, token);
        await vi.waitFor(() => expect(chat.close).toHaveBeenCalledWith("room-1"));
    });

    it("is never opened where a guest may sit", async () => {
        const chat = rooms();
        const { code, room } = opened(chat, true);
        seat(code, "Ana", "ana");
        seat(code, "Gus");
        await store.roomSettled(code);
        expect(chat.open).not.toHaveBeenCalled();
        expect(room()).toEqual({ type: "room", guests: true, channelId: null });
    });

    it("gives no seat, and so no place in it, to somebody without an account", async () => {
        const chat = rooms();
        const { code } = opened(chat);
        const ask = () =>
            join(
                new Request("http://localhost/api", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: "Ana" })
                }),
                { params: Promise.resolve({ code }) }
            );
        expect((await ask()).ok).toBe(false);
        await store.roomSettled(code);
        expect(chat.open).not.toHaveBeenCalled();
        state.user = { id: "ana", name: "Ana" };
        expect(await (await ask()).json()).toMatchObject({ account: true });
        await store.roomSettled(code);
        expect(chat.open).toHaveBeenCalledWith(code, ["owner", "ana"]);
    });
});
