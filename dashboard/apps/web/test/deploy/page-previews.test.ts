/**
 * The picture of a deployed site: which addresses the browser is sent to, that a page
 * which never answered is not kept, and that the browser goes away however it ends.
 */

import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposeSpec, RuntimePorts } from "@polaris/deploy";

const settings = new Map<string, string>();
const deleteMany = vi.fn(async () => ({ count: 1 }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@polaris/db", () => ({ Prisma: {}, prisma: { servicePreview: { deleteMany } } }));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: vi.fn() }));
vi.mock("@/lib/deploy/releases", () => ({ currentReleaseRef: vi.fn() }));
vi.mock("@/lib/deploy/service-networks", () => ({ connectorNetworks: vi.fn() }));
vi.mock("@/lib/deploy/managed-projects", () => ({ polarisProjectIds: async () => new Set() }));

const { SHOOT_SCRIPT } = await import("@/lib/deploy/page-preview-script");
const previews = await import("@/lib/deploy/page-previews");

const subject = { hostname: "shop.example.com", path: "/", container: "shop-web", port: 3000 };
const blank = { create: { width: 1280, height: 800, channels: 3 as const, background: "white" } };
const box = '<svg width="300" height="80"><rect width="300" height="80" fill="#246"/></svg>';
const empty = await sharp(blank).png().toBuffer();
const drawn = await sharp(blank)
    .composite([{ input: Buffer.from(box) }])
    .png()
    .toBuffer();

let shots: { code: number; image: Buffer }[] = [];
let current: Buffer = empty;
const asked: string[] = [];
const up = vi.fn(async (_spec: ComposeSpec) => undefined);
const down = vi.fn(async (_project: string) => undefined);
const ports = {
    composeUp: up,
    composeDown: down,
    runIn: async (_container: string, argv: string[]) => {
        if (argv[0] === "rm") return { code: 0, output: "" };
        asked.push(argv.at(-1)!);
        const shot = shots.shift()!;
        current = shot.image;
        return { code: shot.code, output: "" };
    },
    readFile: async () => new Blob([new Uint8Array(current)]).stream()
} as unknown as RuntimePorts;

beforeEach(() => {
    vi.clearAllMocks();
    asked.length = 0;
    settings.clear();
});

describe("the addresses tried", () => {
    it("are the site's own name sent to its container, then the container", () => {
        const [named, direct] = previews.previewAttempts(subject);
        expect(named!.at(-1)).toBe("http://shop.example.com/");
        expect(named).toContain("--host-resolver-rules=MAP shop.example.com:80 shop-web:3000");
        expect(direct!.at(-1)).toBe("http://shop-web:3000/");
        expect(direct!.some((one) => one.startsWith("--host-resolver-rules"))).toBe(false);
    });

    it("speak to the browser, whose own screenshot switch never comes back", () => {
        for (const argv of previews.previewAttempts(subject)) {
            expect(argv.some((one) => one.startsWith("--screenshot"))).toBe(false);
            expect(argv.slice(4, 8)).toEqual(["/bin/bash", "-c", SHOOT_SCRIPT, "polaris"]);
        }
        expect(spawnSync("bash", ["-n", "-c", SHOOT_SCRIPT], { windowsHide: true }).status).toBe(0);
    });

    it("keep the path the site is served under", () => {
        const under = previews.previewAttempts({ ...subject, path: "docs" });
        expect(under.map((argv) => argv.at(-1))).toEqual([
            "http://shop.example.com/docs",
            "http://shop-web:3000/docs"
        ]);
    });
});

describe("taking one", () => {
    it("keeps a small picture, on the service's networks and within limits", async () => {
        shots = [{ code: 0, image: drawn }];
        const image = await previews.takePreview(ports, "app", ["polaris-proxy"], subject);
        expect(await sharp(image!).metadata()).toMatchObject({ format: "webp", width: 640, height: 400 });
        expect(asked).toEqual(["http://shop.example.com/"]);
        const spec = up.mock.calls[0]![0];
        expect(spec.networks).toEqual(["polaris-proxy"]);
        expect(spec.services[0]).toMatchObject({ cpus: 1, memoryMb: 768, ports: [], volumes: [], restart: "no" });
        expect(down).toHaveBeenLastCalledWith(spec.project);
    });

    it("tries the container when the site's name gave a blank page", async () => {
        shots = [
            { code: 0, image: empty },
            { code: 0, image: drawn }
        ];
        expect(await previews.takePreview(ports, "app", [], subject)).not.toBeNull();
        expect(asked).toEqual(["http://shop.example.com/", "http://shop-web:3000/"]);
    });

    it("keeps nothing when neither answered, and removes the browser", async () => {
        shots = [
            { code: 124, image: empty },
            { code: 0, image: empty }
        ];
        expect(await previews.takePreview(ports, "app", [], subject)).toBeNull();
        expect(down).toHaveBeenCalledTimes(2);
    });

    it("removes the browser when it could not be started", async () => {
        up.mockRejectedValueOnce(new Error("no room"));
        await expect(previews.takePreview(ports, "app", [], subject)).rejects.toThrow("no room");
        expect(down).toHaveBeenCalledTimes(2);
    });
});

describe("the switch", () => {
    it("is on until turned off, which removes what was taken", async () => {
        expect(await previews.pagePreviewsOn()).toBe(true);
        await previews.setPagePreviews(false);
        expect(await previews.pagePreviewsOn()).toBe(false);
        expect(deleteMany).toHaveBeenCalledTimes(1);
        expect(await previews.sweepPagePreviews()).toEqual({ taken: 0, failed: 0 });
        await previews.setPagePreviews(true);
        expect(await previews.pagePreviewsOn()).toBe(true);
    });
});
