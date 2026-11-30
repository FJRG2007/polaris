/**
 * Whether the machine is short of processor, as a call reads it (BUG-0161).
 */

import * as pressure from "@/app/(app)/chat/call-pressure";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("reading a pressure state", () => {
    it("takes only the states the API names", () => {
        expect(pressure.pressureStateOf("serious")).toBe("serious");
        expect(pressure.pressureStateOf("loud")).toBeNull();
        expect(pressure.pressureStateOf(3)).toBeNull();
    });

    it("counts serious and critical as strain, and nothing else", () => {
        expect(pressure.isStrained("critical")).toBe(true);
        expect(pressure.isStrained("serious")).toBe(true);
        expect(pressure.isStrained("fair")).toBe(false);
        expect(pressure.isStrained(null)).toBe(false);
    });
});

describe("holding strain until the machine has been calm a while", () => {
    const calm = { strained: false, calmSince: null };

    it("starts on the first strained reading", () => {
        expect(pressure.nextStrain(calm, "serious", 0)).toEqual({ strained: true, calmSince: null });
    });

    it("keeps it through calm readings, and lifts it only after the release time", () => {
        const held = pressure.nextStrain({ strained: true, calmSince: null }, "nominal", 1_000);
        expect(held).toEqual({ strained: true, calmSince: 1_000 });
        expect(pressure.nextStrain(held, "fair", 1_000 + pressure.PRESSURE_RELEASE_MS - 1).strained).toBe(true);
        expect(pressure.nextStrain(held, "nominal", 1_000 + pressure.PRESSURE_RELEASE_MS).strained).toBe(false);
    });

    it("starts the calm over when strain comes back", () => {
        const held = pressure.nextStrain({ strained: true, calmSince: 1_000 }, "critical", 50_000);
        expect(held).toEqual({ strained: true, calmSince: null });
    });
});

describe("watching the system", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("never reports strain where the browser has no pressure API", () => {
        vi.stubGlobal("PressureObserver", undefined);
        const stop = pressure.watchPressure(() => undefined);
        expect(pressure.machineStrained()).toBe(false);
        stop();
    });

    it("follows the observer while somebody listens, and lets it go with the last listener", () => {
        let deliver: (records: { state: string }[]) => void = () => undefined;
        const disconnect = vi.fn();
        const observe = vi.fn(() => Promise.resolve());
        vi.stubGlobal(
            "PressureObserver",
            class {
                constructor(callback: (records: { state: string }[]) => void) {
                    deliver = callback;
                }
                observe = observe;
                disconnect = disconnect;
            }
        );
        const seen: boolean[] = [];
        const stop = pressure.watchPressure((strained) => seen.push(strained));
        expect(observe).toHaveBeenCalledWith("cpu", { sampleInterval: pressure.PRESSURE_SAMPLE_MS });
        deliver([{ state: "nominal" }, { state: "critical" }]);
        expect(pressure.machineStrained()).toBe(true);
        expect(seen).toEqual([true]);
        stop();
        expect(disconnect).toHaveBeenCalled();
        expect(pressure.machineStrained()).toBe(false);
    });

    it("behaves as if unwatched when the system refuses to be observed", async () => {
        const disconnect = vi.fn();
        vi.stubGlobal(
            "PressureObserver",
            class {
                observe = () => Promise.reject(new DOMException("no", "NotAllowedError"));
                disconnect = disconnect;
            }
        );
        const stop = pressure.watchPressure(() => undefined);
        await Promise.resolve();
        await Promise.resolve();
        expect(disconnect).toHaveBeenCalled();
        expect(pressure.machineStrained()).toBe(false);
        stop();
    });
});

describe("a line losing the call's sound", () => {
    const at = (lost: number, received: number, concealed: number, samples: number) => ({
        lost,
        received,
        concealed,
        samples
    });

    it("adds up every remote voice and leaves out silence nobody sent", () => {
        expect(
            pressure.audioInFrom([
                {
                    type: "inbound-rtp",
                    kind: "audio",
                    packetsLost: 4,
                    packetsReceived: 96,
                    concealedSamples: 900,
                    silentConcealedSamples: 400,
                    totalSamplesReceived: 48_000
                },
                { type: "inbound-rtp", kind: "audio", packetsLost: 1, packetsReceived: 99, totalSamplesReceived: 48_000 },
                { type: "inbound-rtp", kind: "video", packetsLost: 50, packetsReceived: 50 }
            ])
        ).toEqual(at(5, 195, 500, 96_000));
    });

    it("counts loss or a voice played back as guesses as trouble, with enough to go on", () => {
        // Measured on a 1.3 Mbps line with a 3 Mbps copy forced down it: 16.6%
        // of the voice concealed - robotic.
        expect(pressure.audioLinkTroubled(at(0, 0, 0, 0), at(0, 150, 24_000, 144_000))).toBe(true);
        expect(pressure.audioLinkTroubled(at(0, 0, 0, 0), at(10, 140, 0, 144_000))).toBe(true);
        // The same line with the video paused: 1.5% concealed.
        expect(pressure.audioLinkTroubled(at(0, 0, 0, 0), at(2, 148, 2_100, 144_000))).toBe(false);
        // Too little to judge.
        expect(pressure.audioLinkTroubled(at(0, 0, 0, 0), at(5, 10, 9_000, 10_000))).toBe(false);
    });

    it("needs trouble twice in a row to start, and holds once started", () => {
        const calm = { strained: false, calmSince: null, run: 0 };
        const once = pressure.nextLinkStrain(calm, true, 0);
        expect(once.strained).toBe(false);
        const twice = pressure.nextLinkStrain(once, true, 3_000);
        expect(twice.strained).toBe(true);
        const quiet = pressure.nextLinkStrain(twice, false, 6_000);
        expect(quiet.strained).toBe(true);
        expect(pressure.nextLinkStrain(quiet, false, 6_000 + pressure.PRESSURE_RELEASE_MS).strained).toBe(false);
    });

    it("tells the tiles when the line starts to struggle", () => {
        vi.stubGlobal("PressureObserver", undefined);
        const seen: boolean[] = [];
        const stop = pressure.watchPressure((strained) => seen.push(strained));
        pressure.reportLink(true);
        pressure.reportLink(true);
        expect(pressure.layerStrained()).toBe(true);
        // The sender's walk reads the machine only: the viewer's line is not
        // the sharer's to fix.
        expect(pressure.machineStrained()).toBe(false);
        expect(seen).toEqual([true]);
        stop();
        expect(pressure.layerStrained()).toBe(false);
        vi.unstubAllGlobals();
    });
});
