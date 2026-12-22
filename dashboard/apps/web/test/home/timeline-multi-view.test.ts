/**
 * Several cameras at one instant, why a recording was kept, and the watcher
 * that has to stay subscribed for recording on movement to happen at all.
 */

import { describe, expect, it, vi } from "vitest";
import * as model from "@polaris-app/places/src/lib/timeline-model";
import { parseAdjustments, NO_ADJUSTMENTS } from "@/components/view-adjustments";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/app-host", () => ({
    host: { appsInstallPresence: { isAppInstalled: async () => false } }
}));
vi.mock("@polaris-app/places/src/lib/events", () => ({ recordDetection: async () => null }));
vi.mock("@polaris-app/places/src/lib/cameras", () => ({}));

const { signatureOf } = await import("@polaris-app/places/src/lib/watcher");

const clip = (id: string, start: number, end: number, reason = "motion") => ({
    id,
    start,
    end,
    reason
});

describe("the grid", () => {
    it("puts the focused camera first and never shows one twice", () => {
        expect(model.gridCameras(["a", "b", "c"], "b", [], 2)).toEqual(["b", "a"]);
        expect(model.gridCameras(["a", "b", "c"], "a", [undefined, "a"], 3)).toEqual([
            "b",
            "a",
            "c"
        ]);
        expect(model.gridCameras(["a"], "gone", ["gone"], 4)).toEqual(["a"]);
    });

    it("keeps the recording being played while it still covers the instant", () => {
        const clips = [clip("one", 0, 30_000), clip("two", 10_000, 40_000)];
        expect(model.heldClip(clips, clips[0]!, 20_000)?.id).toBe("one");
        expect(model.heldClip(clips, clips[0]!, 35_000)?.id).toBe("two");
        expect(model.heldClip(clips, null, 50_000)).toBeNull();
    });

    it("moves a follower only when it has drifted, less eagerly at speed", () => {
        expect(model.drifted(10, 10.5, 1)).toBe(false);
        expect(model.drifted(10, 12, 1)).toBe(true);
        expect(model.drifted(10, 15, 16)).toBe(false);
    });
});

describe("why a recording was kept", () => {
    it("reads the reason, and takes anything else as movement", () => {
        expect(model.causeOf(clip("a", 0, 1, "continuous"))).toBe("continuous");
        expect(model.causeOf(clip("a", 0, 1, "manual"))).toBe("manual");
        expect(model.causeOf(clip("a", 0, 1))).toBe("motion");
    });

    it("says when recording on movement has nothing detecting it", () => {
        expect(model.emptyLane("motion", [], false)).toBe("noDetector");
        expect(model.emptyLane("continuous", [], false)).toBe("nothingInWindow");
    });
});

describe("the camera watch", () => {
    const camera = {
        address: "192.0.2.10",
        onvifPort: 2020,
        username: "viewer",
        secretNonce: new Uint8Array([1, 2]),
        detector: "camera",
        enabled: true
    };

    it("is not restarted by the camera merely being seen", () => {
        const seen = { ...camera, updatedAt: new Date(2), lastSeenAt: new Date(2) };
        expect(signatureOf(seen)).toBe(signatureOf(camera));
    });

    it("is restarted when what it subscribes with changes", () => {
        const before = signatureOf(camera);
        expect(signatureOf({ ...camera, address: "192.0.2.11" })).not.toBe(before);
        expect(signatureOf({ ...camera, secretNonce: new Uint8Array([3]) })).not.toBe(before);
        expect(signatureOf({ ...camera, detector: "motion" })).not.toBe(before);
    });
});

describe("stored picture adjustments", () => {
    it("are read back within their ranges, and ignored when unreadable", () => {
        expect(parseAdjustments('{"gain":99,"contrast":"x"}')).toEqual({
            ...NO_ADJUSTMENTS,
            gain: 3
        });
        expect(parseAdjustments("{")).toEqual(NO_ADJUSTMENTS);
        expect(parseAdjustments(null)).toEqual(NO_ADJUSTMENTS);
    });
});
