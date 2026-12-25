/**
 * A held arrow on a Tapo camera: one sign-in, then pytapo's `moveMotor` step
 * after step until it is let go.
 */

import { describe, expect, it, vi } from "vitest";

const steps: unknown[] = [];
let signIns = 0;

vi.mock("@polaris/db", () => ({
    prisma: {
        camera: {
            findFirst: async () => ({
                id: "cam",
                vendor: "tapo",
                address: "10.0.9.9",
                controlPin: null
            })
        }
    }
}));
vi.mock("@polaris-app/places/src/lib/cameras", () => ({
    controlCredentials: async () => [{ username: "admin", password: "fixture-password" }]
}));
vi.mock("@polaris-app/places/src/lib/integrations/tapo-camera", () => ({
    TapoError: class extends Error {},
    withCamera: async (_camera: unknown, work: (link: unknown) => Promise<unknown>) => {
        signIns += 1;
        const value = await work({
            multiple: async () => [],
            raw: async () => ({ error_code: 0, motor: { capability: { absolute: "1" } } }),
            call: async (method: string, params: unknown) => {
                steps.push({ method, params });
                return {};
            }
        });
        return { value, pin: null };
    }
}));

const { tapoDrive } = await import("@polaris-app/places/src/lib/tapo-controls");

describe("a held arrow over the Tapo API", () => {
    it("steps on one sign-in until the heading is gone", async () => {
        const headings = [{ pan: 1, tilt: 1 }, null];
        let done: () => void = () => undefined;
        const finished = new Promise<void>((resolve) => (done = resolve));
        await tapoDrive(
            "install",
            "cam",
            { pan: -1, tilt: 0 },
            () => {
                const next = headings.shift() ?? null;
                if (!next) done();
                return next;
            },
            undefined,
            async () => undefined
        );
        await finished;
        expect(signIns).toBe(1);
        expect(steps).toEqual([
            { method: "motorMove", params: { motor: { move: { x_coord: "-10", y_coord: "0" } } } },
            { method: "motorMove", params: { motor: { move: { x_coord: "10", y_coord: "10" } } } }
        ]);
    });
});
