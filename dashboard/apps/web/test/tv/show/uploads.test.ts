import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let dir = "";
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: dir }) }));

const { removeUpload, saveUpload } = await import("@/lib/tv/show/uploads");

const body = (): ReadableStream<Uint8Array> =>
    new ReadableStream({
        start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
        }
    });

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "tv-show-"));
});
afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("a file sent to a TV", () => {
    it("is known by its name", async () => {
        const upload = await saveUpload("holiday.mp4", body());
        expect(upload?.media).toBe("video");
        await removeUpload(upload!.id);
    });

    it("whose name says nothing is taken at the type the browser gave", async () => {
        const upload = await saveUpload("IMG_0042", body(), undefined, "image/jpeg");
        expect(upload).toMatchObject({ mime: "image/jpeg", media: "image" });
        await removeUpload(upload!.id);
    });

    it("is still refused when neither the name nor the type is something a TV shows", async () => {
        expect(await saveUpload("notes", body(), undefined, "application/zip")).toBeNull();
        expect(await saveUpload("drawing", body(), undefined, "image/svg+xml")).toBeNull();
    });
});
