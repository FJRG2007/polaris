/**
 * Why an event has no footage, and what the saved file is called.
 *
 * "No footage of this moment was kept" gave the owner nothing to act on. Every
 * branch of the decision is pinned here, with the fix it points at.
 */

import { describe, expect, it } from "vitest";
import {
    SAVING_GRACE_MS,
    footageFix,
    footageReason,
    type ReasonInput
} from "@polaris-app/places/src/lib/footage-reason";
import { attachment, footageFileName } from "@polaris-app/places/src/lib/footage-name";

const NOW = new Date("2026-12-21T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function input(overrides: Partial<ReasonInput>): ReasonInput {
    return {
        kind: "motion",
        at: new Date(NOW.getTime() - 3 * 60 * 60 * 1000),
        now: NOW,
        recording: "motion",
        enabled: true,
        privacy: false,
        retentionDays: 7,
        offlineSince: null,
        ...overrides
    };
}

describe("footageReason", () => {
    it("says recording is off, and offers to turn it on", () => {
        const reason = footageReason(input({ recording: "off" }));
        expect(reason).toBe("recordingOff");
        expect(footageFix(reason)).toBe("turnOnRecording");
    });

    it("names privacy and a switched-off camera before anything else", () => {
        expect(footageReason(input({ privacy: true, recording: "off" }))).toBe("privacy");
        expect(footageReason(input({ enabled: false, recording: "off" }))).toBe("disabled");
    });

    it("says the camera was unreachable when its outage began before the event", () => {
        const offlineSince = new Date(NOW.getTime() - 5 * 60 * 60 * 1000);
        const reason = footageReason(input({ offlineSince }));
        expect(reason).toBe("unreachable");
        expect(footageFix(reason)).toBe("openSettings");
    });

    it("does not blame an outage that started after the event", () => {
        const offlineSince = new Date(NOW.getTime() - 60 * 60 * 1000);
        expect(footageReason(input({ offlineSince }))).toBe("notSaved");
    });

    it("says retention removed it once the event is older than the camera keeps footage", () => {
        const at = new Date(NOW.getTime() - 8 * DAY);
        const reason = footageReason(input({ at }));
        expect(reason).toBe("expired");
        expect(footageFix(reason)).toBe("none");
    });

    it("asks for a minute while a fresh clip is still being written", () => {
        const at = new Date(NOW.getTime() - SAVING_GRACE_MS / 2);
        expect(footageReason(input({ at }))).toBe("saving");
    });

    it("falls back to nothing being saved for a camera that was recording and answering", () => {
        expect(footageReason(input({}))).toBe("notSaved");
    });

    it("never calls an outage event a missing video", () => {
        expect(footageReason(input({ kind: "offline", recording: "off" }))).toBe("notVideo");
    });

    it("keeps the recording-off answer for an old event too: that is the setting to change", () => {
        const at = new Date(NOW.getTime() - 30 * DAY);
        expect(footageReason(input({ at, recording: "off" }))).toBe("recordingOff");
    });
});

describe("footageFileName", () => {
    it("is camera, date and time", () => {
        expect(footageFileName("Front Door", new Date("2026-12-21T03:12:09Z"), "mp4")).toBe(
            "front-door-2026-12-21-03-12-09.mp4"
        );
    });

    it("survives accents, symbols and an empty name", () => {
        expect(footageFileName("Cámara / Jardín", new Date("2026-01-02T00:00:00Z"), "jpg")).toBe(
            "camara-jardin-2026-01-02-00-00-00.jpg"
        );
        expect(footageFileName("???", new Date("2026-01-02T00:00:00Z"), "jpg")).toBe(
            "camera-2026-01-02-00-00-00.jpg"
        );
    });

    it("builds a header value that cannot be broken out of", () => {
        expect(attachment('a"b\\c.mp4')).toBe('attachment; filename="a_b_c.mp4"');
    });
});
