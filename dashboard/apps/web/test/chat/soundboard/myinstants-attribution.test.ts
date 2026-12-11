/**
 * An imported sound keeps where it came from.
 *
 * The upload action reads the source the dialog sent, keeps it only in its
 * canonical MyInstants form, and the row is written with it; a plain upload
 * carries none and a source pointing anywhere else is refused. The database
 * and the session are stand-ins here.
 */

import { encodeWav } from "@/lib/chat/sound-file";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SPACE = "0193b0f0-0000-7000-8000-0000000000aa";
const ADA = "0193b0f0-0000-7000-8000-0000000000a1";

let created: Record<string, unknown>[] = [];

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_DB_PROVIDER: "sqlite", POLARIS_AUTH_SECRET: "test-secret-not-real" })
}));
vi.mock("@/lib/chat/call-server", () => ({ sendToRoom: async () => "sent" }));
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: ADA }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/chat/access", async (importActual) => {
    const actual = await importActual<typeof import("@/lib/chat/access")>();
    return { ...actual, requireSpace: async () => "admin" };
});

function row(data: Record<string, unknown>) {
    return {
        id: "0193b0f0-0000-7000-8000-0000000000c1",
        spaceId: data.spaceId,
        name: data.name,
        emoji: data.emoji,
        volume: data.volume,
        durationMs: data.durationMs,
        createdAt: new Date("2026-12-02T00:00:00Z"),
        sourceUrl: data.sourceUrl ?? null,
        sourceTitle: data.sourceTitle ?? null,
        uploader: { name: "Ada" }
    };
}

vi.mock("@polaris/db", () => {
    const tx = {
        $queryRaw: async () => [],
        chatSpaceSound: {
            count: async () => 0,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                created.push(data);
                return row(data);
            }
        }
    };
    return { prisma: { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } };
});

const { uploadSoundAction } = await import("@/app/(app)/chat/soundboard-actions");

function form(extra: Record<string, string> = {}): FormData {
    const data = new FormData();
    data.set("spaceId", SPACE);
    data.set("name", "Faaah");
    data.set("emoji", "");
    data.set("volume", "1");
    const wav = encodeWav(new Float32Array(4410));
    data.set("file", new Blob([wav as BlobPart], { type: "audio/wav" }), "sound.wav");
    for (const [key, value] of Object.entries(extra)) data.set(key, value);
    return data;
}

beforeEach(() => {
    created = [];
});

describe("an imported sound's attribution", () => {
    it("is stored with the sound, in its canonical form, and handed back", async () => {
        const answer = await uploadSoundAction(
            form({ sourceUrl: "http://myinstants.com/es/instant/FAAAH-63455", sourceTitle: "  FAAAH " })
        );
        expect(answer.error).toBeUndefined();
        expect(created[0]).toMatchObject({
            sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/",
            sourceTitle: "FAAAH"
        });
        expect(answer.sound).toMatchObject({
            sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/",
            sourceTitle: "FAAAH"
        });
    });

    it("is absent from a plain upload", async () => {
        const answer = await uploadSoundAction(form());
        expect(answer.sound).toMatchObject({ sourceUrl: null, sourceTitle: null });
        expect(created[0]).not.toHaveProperty("sourceUrl");
    });

    it("refuses a source that is not a MyInstants address, and stores nothing", async () => {
        const answer = await uploadSoundAction(
            form({ sourceUrl: "https://evil.example/x.mp3", sourceTitle: "x" })
        );
        expect(answer.error).toBe("errors.notDone");
        expect(created).toHaveLength(0);
    });
});
