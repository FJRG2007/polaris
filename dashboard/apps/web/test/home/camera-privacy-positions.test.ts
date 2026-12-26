/**
 * Turning the lens with privacy, and the positions and automation step that
 * name where to.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import * as auto from "@polaris-app/places/src/lib/automation-kinds";
import { stepOfNode } from "@polaris-app/places/src/lib/automation-nodes";
import { privacyPositionsSchema } from "@polaris-app/places/src/lib/schemas";
import {
    lensPrivacy,
    TapoError,
    type TapoLink
} from "@polaris-app/places/src/lib/integrations/tapo-camera";

const CAM = "0192f2a4-6c1e-7c3a-9a40-aaaaaaaaaaaa";

function lens(masked: boolean, options: { stuck?: boolean } = {}) {
    const done: string[] = [];
    const link = {
        call: async (method: string, params: Record<string, any>) => {
            if (method === "getLensMaskConfig")
                return { lens_mask: { lens_mask_info: { enabled: masked ? "on" : "off" } } };
            if (method === "setLensMaskConfig") {
                masked = params.lens_mask.lens_mask_info.enabled === "on";
                done.push(masked ? "mask" : "unmask");
                return {};
            }
            if (options.stuck) throw new TapoError("failed");
            done.push(`move ${params.preset.goto_preset.id}`);
            return {};
        }
    } as unknown as TapoLink;
    const wait = async () => {
        done.push("wait");
    };
    return { link, wait, done };
}

const presets = { on: "1", off: "2" };

describe("privacy with positions", () => {
    it("moves before masking, and after unmasking", async () => {
        const on = lens(false);
        expect(await lensPrivacy(on.link, true, presets, on.wait)).toEqual({ private: true });
        expect(on.done).toEqual(["move 1", "wait", "mask"]);
        const off = lens(true);
        expect(await lensPrivacy(off.link, false, presets, off.wait)).toEqual({ private: false });
        expect(off.done).toEqual(["unmask", "move 2"]);
    });

    it("does not move a camera already as asked, or one only being read", async () => {
        const same = lens(true);
        await lensPrivacy(same.link, true, presets, same.wait);
        await lensPrivacy(same.link, null, presets, same.wait);
        expect(same.done).toEqual([]);
    });

    it("still goes private when the camera will not turn, and says so", async () => {
        const stuck = lens(false, { stuck: true });
        expect(await lensPrivacy(stuck.link, true, presets, stuck.wait)).toEqual({
            private: true,
            moved: false
        });
        expect(stuck.done).toEqual(["mask"]);
    });
});

describe("the schemas", () => {
    it("takes positions or nothing for each", () => {
        expect(
            privacyPositionsSchema.safeParse({ cameraId: CAM, on: "1", off: null }).success
        ).toBe(true);
        for (const bad of [
            { cameraId: "x", on: null, off: null },
            { cameraId: CAM, on: "", off: null },
            { cameraId: CAM, on: null }
        ])
            expect(privacyPositionsSchema.safeParse(bad).success).toBe(false);
    });

    it("has a move step that names a camera and a position", () => {
        const step = { kind: "move", cameraId: CAM, preset: "1" };
        expect(stepOfNode("step1", step)).toMatchObject(step);
        expect(stepOfNode("step1", { ...step, preset: "" })).toBeNull();
        expect(stepOfNode("step1", { ...step, cameraId: "" })).toBeNull();
        expect(auto.blankStep("move")).toMatchObject({ kind: "move", cameraId: "", preset: "" });
    });
});
