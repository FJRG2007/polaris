/**
 * Which way a Tapo camera is moved: its own API first on a C200, ONVIF first on
 * the others, each falling back to the other, and a hold stepped over one
 * sign-in until it is let go.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let modelId = "tapo-c200";
let onvifFails = false;
let tapoFails = false;
let heading: (() => { pan: number; tilt: number } | null) | null = null;

class FakeOnvifError extends Error {
    readonly failure = "refused";
}

vi.mock("@polaris/db", () => ({
    prisma: { camera: { findFirst: async () => ({ vendor: "tapo", modelId }) } }
}));
vi.mock("@polaris-app/places/src/lib/cameras", () => ({
    cameraTarget: async () => ({ address: "10.0.9.9", onvifPort: 2020 })
}));
vi.mock("@polaris-app/places/src/lib/onvif", () => ({
    OnvifError: FakeOnvifError,
    getProfiles: async () => [{ token: "profile_1" }],
    ptzMove: async () => {
        calls.push("onvif move");
        if (onvifFails) throw new FakeOnvifError("refused");
    },
    ptzStop: async () => void calls.push("onvif stop")
}));
vi.mock("@polaris-app/places/src/lib/tapo-controls", () => ({
    tapoDrive: async (
        _install: string,
        _camera: string,
        first: { pan: number; tilt: number },
        next: typeof heading
    ) => {
        calls.push(`tapo step ${first.pan},${first.tilt}`);
        if (tapoFails) throw new Error("no motor");
        heading = next;
    }
}));

const ptz = await import("@polaris-app/places/src/lib/ptz");
const up = { pan: 0, tilt: 1, zoom: 0 } as const;
const right = { pan: 1, tilt: 0, zoom: 0 } as const;
const order = (seq: number) => ({ client: "pad", seq });

beforeEach(() => {
    calls.length = 0;
    modelId = "tapo-c200";
    onvifFails = false;
    tapoFails = false;
    heading = null;
});

describe("moving a Tapo camera", () => {
    it("steps a C200 over its own API, following the held direction until the stop", async () => {
        await ptz.move("install", "c200", up, order(1));
        await ptz.move("install", "c200", right, { ...order(2), held: true });
        expect(calls).toEqual(["tapo step 0,1"]);
        expect(heading?.()).toMatchObject({ pan: 1, tilt: 0 });
        await ptz.stop("install", "c200", order(3));
        expect(heading?.()).toBeNull();
        expect(calls).toEqual(["tapo step 0,1"]);
    });

    it("takes one step only for a tap released before the camera was reached", async () => {
        const pressing = ptz.move("install", "tapped", up, order(10));
        await ptz.stop("install", "tapped", order(11));
        await pressing;
        expect(calls.filter((call) => call.startsWith("tapo"))).toEqual(["tapo step 0,1"]);
        expect(heading?.()).toBeNull();
    });

    it("drops a move that arrives after its own stop", async () => {
        await ptz.stop("install", "late", order(5));
        calls.length = 0;
        await ptz.move("install", "late", up, order(4));
        expect(calls).toEqual([]);
    });

    it("tries ONVIF first on other models and remembers the fallback", async () => {
        modelId = "tapo-c210";
        onvifFails = true;
        await ptz.move("install", "c210", up);
        await ptz.stop("install", "c210");
        await ptz.move("install", "c210", up);
        expect(calls).toEqual(["onvif move", "tapo step 0,1", "tapo step 0,1"]);
    });

    it("falls back to ONVIF when the camera's own API will not move it", async () => {
        tapoFails = true;
        await ptz.move("install", "fallback", up);
        expect(calls).toEqual(["tapo step 0,1", "onvif move"]);
    });
});
