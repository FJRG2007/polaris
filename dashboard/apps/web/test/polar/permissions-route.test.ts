import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
    permissionView: vi.fn(),
    setPermissions: vi.fn()
}));

vi.mock("@/lib/polar/access", () => ({
    polarCaller: vi.fn(async () => ({ id: "0193b3a2-0000-7000-8000-00000000aaaa" }))
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/polar/permission-store", () => store);
const signIn = vi.hoisted(() => ({
    signInOffModes: vi.fn(async (): Promise<string[]> => []),
    setSignInOffModes: vi.fn(async () => undefined)
}));
vi.mock("@/lib/polar/sign-in-switch", () => signIn);

import { PATCH } from "@/app/api/polar/permissions/route";

const patch = (body: unknown) =>
    PATCH(
        new Request("http://x/api/polar/permissions", {
            method: "PATCH",
            body: JSON.stringify(body)
        })
    );

describe("PATCH /api/polar/permissions", () => {
    beforeEach(() => {
        store.setPermissions.mockReset();
    });

    it("refuses a mode above the cap: the client cannot raise it", async () => {
        store.setPermissions.mockResolvedValue("above_cap");
        const response = await patch({ mode: "bypass" });
        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toEqual({ error: "above_cap" });
    });

    it("refuses what it does not know, and anything extra", async () => {
        expect((await patch({ mode: "yolo" })).status).toBe(400);
        expect((await patch({ mode: "auto", cap: "bypass" })).status).toBe(400);
        expect((await patch({ categories: ["everything"] })).status).toBe(400);
        expect(store.setPermissions).not.toHaveBeenCalled();
    });

    it("answers the mode in force", async () => {
        store.setPermissions.mockResolvedValue({
            mode: "auto",
            cap: "auto",
            categories: ["read_web"],
            rules: []
        });
        const response = await patch({ mode: "auto", categories: ["read_web"] });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            signInOff: [],
            mode: "auto",
            cap: "auto",
            categories: ["read_web"],
            rules: []
        });
    });
});

describe("the sign-in switch", () => {
    it("is saved per mode and answered back", async () => {
        signIn.signInOffModes.mockResolvedValueOnce(["bypass"]);
        const response = await PATCH(
            new Request("http://x/api/polar/permissions", {
                method: "PATCH",
                body: JSON.stringify({ signInOff: ["bypass"] })
            })
        );
        expect(signIn.setSignInOffModes).toHaveBeenCalledWith(expect.any(String), ["bypass"]);
        expect(((await response.json()) as { signInOff: string[] }).signInOff).toEqual(["bypass"]);
    });
});
