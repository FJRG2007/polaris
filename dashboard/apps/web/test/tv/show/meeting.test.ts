/**
 * A call on a meeting room's TV: only somebody in the call can put it on one of
 * their own TVs, the TV gets a connection that receives and nothing else, and it
 * stops with the sender's seat.
 */

import * as room from "@/lib/tv/show/room";
import { TokenVerifier } from "livekit-server-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TV = "11111111-1111-4111-8111-111111111111";
const MEETING = "22222222-2222-4222-8222-222222222222";
const SECRET = "test-secret-of-at-least-thirty-two-chars";

let seated = true;
const removed = vi.fn(async () => true);

vi.mock("@polaris/db", () => ({
    prisma: {
        apiKey: {
            count: async () => 1,
            findMany: async () => [
                { id: TV, name: "TV", clientName: "Meeting room", clientBuild: 23 }
            ]
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key", POLARIS_DATA_DIR: "/tmp/polaris" })
}));
vi.mock("@/lib/cast/cast-service", () => ({ readSource: async () => new Response() }));
vi.mock("@/lib/chat/call-server", () => ({
    applyToSeat: removed,
    callServer: async () => ({ url: "/livekit", apiKey: "polaris", apiSecret: SECRET })
}));
vi.mock("@/lib/tv/show/room-seat", () => ({
    roomSeat: async (userId: string, meetingId: string) =>
        seated && userId === "owner" && meetingId === MEETING ? { title: "Weekly" } : null,
    roomEncrypted: async () => true
}));

const service = await import("@/lib/tv/show/service");

const put = (userId = "owner", keyId = TV) =>
    service.showMeeting({ userId, keyId, meetingId: MEETING, fallbackTitle: "Call" });

async function opened() {
    const session = await put();
    const show = service.tvShows.get(session.id)!;
    const ticket = service.openPath(show, "en-US").split("#")[1]!;
    const answer = (await service.openShow(ticket, true))!;
    const request = new Request("https://polaris.example/api/tv/show/sync", {
        headers: { cookie: answer.cookie.split(";")[0]! }
    });
    return { show: answer.show, request };
}

beforeEach(() => {
    seated = true;
    removed.mockClear();
});

describe("putting a call on a TV", () => {
    it("is refused to somebody who is not in the call", async () => {
        seated = false;
        await expect(put()).rejects.toMatchObject({ code: "notInCall" });
    });

    it("is refused on a TV that is not the caller's", async () => {
        await expect(put("owner", "another-tv")).rejects.toMatchObject({ code: "notYourTv" });
    });

    it("names the show after the meeting", async () => {
        expect(await put()).toMatchObject({ title: "Weekly", kind: "meeting", meetingId: MEETING });
    });
});

describe("the TV's seat", () => {
    it("receives and publishes nothing", async () => {
        const { show } = await opened();
        const endpoint = { url: "/livekit", apiKey: "polaris", apiSecret: SECRET, shipped: true };
        const ticket = (await service.meetingTicket(endpoint, show))!;
        const claims = await new TokenVerifier("polaris", SECRET).verify(ticket.token);
        expect(claims.sub).toBe(room.tvIdentity(show.id));
        expect(claims.video).toMatchObject({
            room: MEETING,
            roomJoin: true,
            canPublish: false,
            canPublishData: false,
            canSubscribe: true
        });
        expect(ticket.encrypted).toBe(true);
    });

    it("ends, and is put out of the room, when the sender leaves the call", async () => {
        const { show, request } = await opened();
        expect(await service.viewedShow(request)).not.toBeNull();
        seated = false;
        expect(await service.viewedShow(request)).toBeNull();
        expect(service.tvShows.get(show.id)!.state.phase).toBe("ended");
        expect(removed).toHaveBeenCalledWith(MEETING, room.tvIdentity(show.id), { kind: "remove" });
    });

    it("takes the layout and sound from the sender, and reports what the TV did", async () => {
        const { show } = await opened();
        const view = service.controlShow("owner", show.id, { command: "layout", layout: "grid" });
        expect(view.layout).toBe("grid");
        expect(view.allowed).toEqual(["mute", "layout", "stop"]);
        const answer = service.tvShows.sync(show.id, TV, {
            ack: 1,
            report: { phase: "playing", muted: true, layout: "screen" }
        });
        expect(answer.commands).toEqual([]);
        expect(service.showView(show)).toMatchObject({ layout: "screen" });
        expect(() =>
            service.controlShow("somebody-else", show.id, { command: "stop" })
        ).toThrowError("gone");
    });
});

describe("the room's layout", () => {
    it("keeps the TV out of the key leadership and off the roster", () => {
        expect(room.tvIdentity("x") > "ffffffff-ffff-ffff-ffff-ffffffffffff").toBe(true);
        expect(room.isTvIdentity(room.tvIdentity("x"))).toBe(true);
    });

    it("shows the grid while nothing is shared", () => {
        expect(room.stageFor("screen", false)).toBe("grid");
        expect(room.stageFor("auto", true)).toBe("stage");
        expect(room.nextLayout("screen")).toBe("auto");
        expect(room.nextLayout("auto", -1)).toBe("screen");
        expect([1, 2, 4, 5, 10].map(room.gridColumns)).toEqual([1, 2, 2, 3, 4]);
    });
});
