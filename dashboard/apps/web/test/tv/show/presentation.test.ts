/**
 * A presentation on a TV over HTTP: the person sends it and drives it, the TV
 * draws it without ever being handed the speaker notes, the presenter view reads
 * them, and nobody else's session reaches any of it.
 */

import * as Y from "yjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankPptx, openPptx, savePptx, setSlideNotes } from "@polaris/pptx";

let user = "owner";
let canUseOffice = true;
let file: Uint8Array = new Uint8Array();

const content = (() => {
    const doc = new Y.Doc();
    doc.getArray("slides").push([{ id: "s1", notes: "kept on the slide" }, { id: "s2" }]);
    doc.getMap("notes").set("s2", "Say thank you");
    return Y.encodeStateAsUpdate(doc);
})();

vi.mock("@polaris/db", () => ({
    prisma: {
        apiKey: {
            count: async () => 1,
            findMany: async () => [
                { id: "0b8f6d1e-1111-4a7a-9a57-000000000001", name: "TV", clientName: "Den", clientBuild: 23 }
            ]
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key", POLARIS_DATA_DIR: "/tmp/polaris" })
}));
vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: user }) }));
vi.mock("@/lib/session", () => ({ sessionCan: async () => canUseOffice }));
vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: async (id: string) => ({ id }) }));
vi.mock("@/lib/office/documents", () => ({
    readDocument: async (actor: { id: string }) =>
        actor.id === "owner" ? { view: { kind: "slides", title: "Quarterly" }, content } : null
}));
vi.mock("@/lib/cast/cast-service", () => ({
    CastRefusal: class extends Error {},
    castSessionsOf: () => [],
    startCast: async () => {
        throw new Error("not a cast device");
    },
    controlCast: async () => {
        throw new Error("not a cast");
    },
    readSource: async () =>
        new Response(file as BodyInit, {
            headers: {
                "content-type":
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            }
        })
}));
vi.mock("@/lib/chat/call-server", () => ({ callServer: async () => null }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));

const sessions = await import("@/app/api/cast/sessions/route");
const control = await import("@/app/api/cast/sessions/[id]/route");
const presenterDeck = await import("@/app/api/cast/sessions/[id]/deck/route");
const openRoute = await import("@/app/api/tv/show/open/route");
const syncRoute = await import("@/app/api/tv/show/sync/route");
const tvDeck = await import("@/app/api/tv/show/deck/route");
const { tvShows, openPath } = await import("@/lib/tv/show/service");

const ORIGIN = "https://polaris.example";
const TV = "polaris:0b8f6d1e-1111-4a7a-9a57-000000000001";

const post = (path: string, body: unknown, cookie = "") =>
    new Request(`${ORIGIN}${path}`, { method: "POST", body: JSON.stringify(body), headers: { cookie } });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function send(source: unknown) {
    const response = await sessions.POST(
        post("/api/cast/sessions", { deviceId: TV, source, title: "Talk" })
    );
    return { status: response.status, body: (await response.json()) as { session?: Record<string, never> } };
}

/** The TV takes the show, as its page does. */
async function takenBy(id: string): Promise<string> {
    const ticket = openPath(tvShows.get(id)!, "en-US").split("#")[1]!;
    const opened = await openRoute.POST(post("/api/tv/show/open", { ticket }));
    expect(await opened.clone().json()).toMatchObject({ media: "slides" });
    return opened.headers.get("set-cookie")!.split(";")[0]!;
}

const notesFor = async (id: string) => {
    const response = await presenterDeck.GET(new Request(ORIGIN), params(id));
    return { status: response.status, deck: (await response.json()) as { notes?: string[] } };
};

const onTv = async (cookie: string) =>
    (await tvDeck.GET(new Request(`${ORIGIN}/api/tv/show/deck`, { headers: { cookie } }))).text();

beforeEach(() => {
    user = "owner";
    canUseOffice = true;
});

describe("a Polaris presentation on a TV", () => {
    const office = { kind: "office", documentId: "d1" };

    it("gives the presenter the notes and the TV none", async () => {
        const session = (await send(office)).body.session!;
        expect(session).toMatchObject({ media: "slides", title: "Quarterly" });
        const cookie = await takenBy(session.id);

        expect((await notesFor(session.id)).deck.notes).toEqual(["kept on the slide", "Say thank you"]);
        const shown = await onTv(cookie);
        expect(JSON.parse(shown).slides).toEqual([
            { id: "s1", notes: "" },
            { id: "s2", notes: "" }
        ]);
        expect(shown).not.toContain("thank you");
        expect(shown).not.toContain("kept on the slide");
    });

    it("carries a press to the TV and the TV's place back", async () => {
        const session = (await send(office)).body.session!;
        const cookie = await takenBy(session.id);
        const pressed = await control.POST(post("/x", { command: "goto", page: 2 }), params(session.id));
        expect((await pressed.json()).session.pending).toBe(1);

        const first = await syncRoute.POST(post("/x", { ack: 0, report: null }, cookie));
        const { commands } = (await first.json()) as { commands: { seq: number; command: unknown }[] };
        expect(commands.map((one) => one.command)).toEqual([{ command: "goto", page: 2 }]);
        tvShows.sync(session.id, tvShows.get(session.id)!.keyId, {
            ack: commands[0]!.seq,
            report: { phase: "playing", page: 2, pages: 2, step: 0 }
        });

        const listed = (await (await sessions.GET()).json()) as { sessions: { id: string }[] };
        expect(listed.sessions.find((one) => one.id === session.id)).toMatchObject({
            page: 2,
            pages: 2,
            step: 0,
            pending: 0
        });
    });

    it("keeps everybody else out of the notes and the controls", async () => {
        const session = (await send(office)).body.session!;
        await takenBy(session.id);
        user = "somebody-else";
        expect((await notesFor(session.id)).status).toBe(422);
        const pressed = await control.POST(post("/x", { command: "next" }), params(session.id));
        expect(pressed.status).toBe(422);
        expect((await send(office)).status).toBe(422);
    });

    it("stops reading once the sender loses the office permission", async () => {
        const session = (await send(office)).body.session!;
        const cookie = await takenBy(session.id);
        canUseOffice = false;
        expect((await notesFor(session.id)).status).toBe(422);
        expect(await onTv(cookie)).toBe("Not found");
    });
});

describe("a .pptx on a TV", () => {
    it("is drawn without its notes, which only the presenter reads", async () => {
        const opened = await openPptx(await createBlankPptx());
        setSlideNotes(opened, 0, "Remember the demo");
        file = await savePptx(opened);

        const session = (await send({ kind: "drive", connection: "c1", path: "a/talk.pptx" })).body
            .session!;
        expect(session.media).toBe("slides");
        const cookie = await takenBy(session.id);

        expect((await notesFor(session.id)).deck.notes).toEqual(["Remember the demo"]);
        const shown = await onTv(cookie);
        expect(JSON.parse(shown)).toMatchObject({ type: "pptx" });
        expect(shown).not.toContain("Remember the demo");
    });
});
