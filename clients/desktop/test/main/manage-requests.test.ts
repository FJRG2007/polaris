/**
 * What the app's own Manage window may ask: only the listed shapes, and only
 * about hosts on the list.
 */

import { describe, expect, it, vi } from "vitest";
import { handleManage, recoveryActionSchema, type ManageHost } from "@/main/manage-requests";

const ORIGIN = "https://polaris.example.com";

function fakeHost() {
    const host = {
        state: vi.fn(() => ({ servers: [{ origin: ORIGIN }] })),
        health: vi.fn(async () => "broken" as const),
        add: vi.fn(async () => ({ ok: true as const })),
        browser: vi.fn(),
        makeDefault: vi.fn(() => ({ ok: true as const })),
        toggle: vi.fn(() => true)
    };
    return { host, as: host as unknown as ManageHost };
}

describe("the Manage window's requests", () => {
    it("reaches the action it names", async () => {
        const { host, as } = fakeHost();
        await expect(handleManage({ kind: "health", origin: ORIGIN }, as)).resolves.toBe("broken");
        await handleManage({ kind: "add", address: ORIGIN, name: "Home" }, as);
        expect(host.add).toHaveBeenCalledWith(ORIGIN, "Home");
    });

    it("refuses a host that is not listed", async () => {
        const { host, as } = fakeHost();
        await expect(handleManage({ kind: "browser", origin: "https://other.example.com" }, as)).resolves.toBeNull();
        await expect(handleManage({ kind: "default", origin: "file:///etc/passwd" }, as)).resolves.toBeNull();
        expect(host.browser).not.toHaveBeenCalled();
        expect(host.makeDefault).not.toHaveBeenCalled();
    });

    it("refuses anything that is not a request", async () => {
        const { host, as } = fakeHost();
        for (const raw of [null, "state", { kind: "nope" }, { kind: "toggle", name: "__proto__", on: true }, { kind: "add", address: 5, name: "" }]) {
            await expect(handleManage(raw, as)).resolves.toBeNull();
        }
        expect(host.toggle).not.toHaveBeenCalled();
        expect(host.add).not.toHaveBeenCalled();
    });

    it("takes only the recovery screen's own presses", () => {
        expect(recoveryActionSchema.safeParse({ kind: "reload" }).success).toBe(true);
        expect(recoveryActionSchema.safeParse({ kind: "switch" }).success).toBe(false);
        expect(recoveryActionSchema.safeParse({ kind: "eval" }).success).toBe(false);
    });
});
