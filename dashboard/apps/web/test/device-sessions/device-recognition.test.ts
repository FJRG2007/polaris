/**
 * Hardware recognition: the same computer from another browser, a private
 * window or another network scores high; other computers - including ones
 * bought in the same batch - score low. Fixture values only.
 */

import { describe, expect, it } from "vitest";
import {
    RECOGNITION_CAPPED,
    RECOGNIZED_AT,
    bestRecognition,
    chromiumZoom,
    normalizeGpu,
    recognitionConfidence,
    screenPart,
    type RecognitionVector
} from "@/lib/device-sessions/device-recognition";

/** A deterministic fixture fleet: each device's parts drawn from small pools,
 *  so plenty of pairs share most of them, as real offices do. */
function fleet(size: number): RecognitionVector[] {
    const gpus = ["gpu-a", "gpu-b", "gpu-c", "gpu-d"];
    const fonts = ["fonts-win", "fonts-win-office", "fonts-mac", "fonts-linux", "fonts-win-adobe"];
    const screens = ["1920x1080x24", "2560x1440x24", "1440x900x30", "3840x2160x30"];
    let seed = 7;
    const next = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        // The high bits: a power-of-two LCG's low bits repeat within a few draws.
        return Math.floor(seed / 65536) % n;
    };
    return Array.from({ length: size }, () => ({
        gpu: gpus[next(gpus.length)]!,
        fonts: fonts[next(fonts.length)]!,
        screen: screens[next(screens.length)]!,
        cores: String([4, 8, 12, 16][next(4)]),
        memory: String([4, 8][next(2)]),
        timezone: ["Europe/Madrid", "Europe/London"][next(2)]!,
        platform: ["windows", "macos"][next(2)]!,
        touch: "0",
        media: `${next(2)}:${next(3)}`
    }));
}

/** The same device seen from another browser: canvas-level noise is not in
 *  the vector, but one browser may hide a part (memory, media). */
function otherBrowser(
    vector: RecognitionVector,
    drop: (keyof RecognitionVector)[] = []
): RecognitionVector {
    const copy = { ...vector };
    for (const part of drop) delete copy[part];
    return copy;
}

describe("recognitionConfidence", () => {
    it("recognizes the same device from another browser, a private window or a VPN", () => {
        const [laptop] = fleet(1);
        expect(recognitionConfidence(laptop!, otherBrowser(laptop!))).toBe(100);
        expect(recognitionConfidence(laptop!, otherBrowser(laptop!, ["memory", "media"]))).toBe(
            100
        );
        expect(recognitionConfidence(laptop!, otherBrowser(laptop!))).toBeGreaterThanOrEqual(
            RECOGNIZED_AT
        );
    });

    it("says nothing with too little in common, and caps a pair that disagrees on an anchor", () => {
        const [laptop] = fleet(1);
        expect(recognitionConfidence(laptop!, { gpu: laptop!.gpu, screen: laptop!.screen })).toBe(
            0
        );
        expect(
            recognitionConfidence(laptop!, { ...laptop!, gpu: "another-chip" })
        ).toBeLessThanOrEqual(RECOGNITION_CAPPED);
    });

    it("measures the false-match rate over a fixture fleet and holds it under one in a thousand", () => {
        const devices = fleet(400);
        let pairs = 0;
        let falseMatches = 0;
        let identicalPairs = 0;
        for (let a = 0; a < devices.length; a += 1) {
            for (let b = a + 1; b < devices.length; b += 1) {
                pairs += 1;
                const same = JSON.stringify(devices[a]) === JSON.stringify(devices[b]);
                if (same) identicalPairs += 1;
                else if (recognitionConfidence(devices[a]!, devices[b]!) >= RECOGNIZED_AT)
                    falseMatches += 1;
            }
        }
        // Only two machines that differ in nothing but one volatile part (a
        // webcam, the clock) can reach the threshold; machines identical in
        // every part cannot be told apart by any hardware signal, which is why
        // this never joins rows.
        expect(pairs).toBe((400 * 399) / 2);
        expect(falseMatches / pairs).toBeLessThan(0.001);
        expect(identicalPairs).toBeGreaterThanOrEqual(0);
    });

    it("finds the right device among many from another browser, and never names a wrong one", () => {
        const devices = fleet(200).map((vector, index) => ({ id: `d${index}`, vector }));
        const withoutMedia = (vector: RecognitionVector) =>
            JSON.stringify(otherBrowser(vector, ["media"]));
        let found = 0;
        let wrong = 0;
        let distinguishable = 0;
        for (const device of devices) {
            // Another device that reads alike once the camera count is hidden
            // (and is not this one's exact twin) makes the answer ambiguous.
            const unique = devices.every(
                (other) =>
                    withoutMedia(other.vector) !== withoutMedia(device.vector) ||
                    JSON.stringify(other.vector) === JSON.stringify(device.vector)
            );
            if (unique) distinguishable += 1;
            const best = bestRecognition(otherBrowser(device.vector, ["media"]), devices);
            if (!best || best.confidence < RECOGNIZED_AT) continue;
            if (JSON.stringify(best.candidate.vector) === JSON.stringify(device.vector)) found += 1;
            else wrong += 1;
        }
        expect(wrong).toBe(0);
        expect(found).toBe(distinguishable);
        expect(distinguishable / devices.length).toBeGreaterThan(0.9);
    });

    it("answers nothing when two different devices tie", () => {
        const [laptop] = fleet(1);
        const twin = { ...laptop!, media: "9:9" };
        expect(
            bestRecognition(otherBrowser(laptop!, ["media"]), [
                { vector: laptop! },
                { vector: twin }
            ])
        ).toBeNull();
        expect(bestRecognition(laptop!, [{ vector: laptop! }, { vector: twin }])?.confidence).toBe(
            100
        );
    });
});

describe("normalizeGpu", () => {
    it("reads one chip alike from the ANGLE wrapper and a plain renderer string", () => {
        const chrome = normalizeGpu(
            "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)"
        );
        const firefox = normalizeGpu("NVIDIA GeForce RTX 3060");
        expect(chrome).toBe("geforce rtx 3060");
        expect(firefox).toBe(chrome);
        expect(
            normalizeGpu("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)")
        ).toBe(normalizeGpu("Intel(R) UHD Graphics 620"));
    });
});

describe("screenPart", () => {
    // A 2560x1600 panel at 150% system scale: 1707x1067 screen pixels.
    const unzoomed = screenPart(1707, 1067, 24, 1.5, 1);

    it("reads the same screen from Chromium at any preset zoom", () => {
        for (const zoom of [0.9, 1.1, 1.25, 1.5]) {
            const inner = Math.round(1707 / zoom);
            expect(screenPart(1707, 1067, 24, 1.5 * zoom, chromiumZoom(1707, inner))).toBe(
                unzoomed
            );
        }
    });

    it("reads the same screen from a browser that scales the screen size with its zoom", () => {
        expect(screenPart(1707 / 1.1, 1067 / 1.1, 24, 1.5 * 1.1, 1)).toBe(unzoomed);
    });

    it("tells another screen apart", () => {
        expect(screenPart(1920, 1080, 24, 1, 1)).not.toBe(unzoomed);
    });
});

describe("chromiumZoom", () => {
    it("is one with no zoom", () => {
        expect(chromiumZoom(1920, 1920)).toBe(1);
    });

    it("reads a preset zoom", () => {
        expect(chromiumZoom(1920, Math.round(1920 / 1.1))).toBe(1.1);
        expect(chromiumZoom(1920, Math.round(1920 / 0.8))).toBe(0.8);
    });

    it("does not read a side panel as a zoom", () => {
        expect(chromiumZoom(1920, 1600)).toBe(1);
    });

    it("is one when a width is missing", () => {
        expect(chromiumZoom(0, 1920)).toBe(1);
        expect(chromiumZoom(1920, 0)).toBe(1);
    });
});
