// @vitest-environment jsdom

/** The closed-container card: what it accepts, and what a deploy makes of it. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { foldersOf, hardeningSchema, storedHardening } from "@/lib/deploy/hardening-schema";

const setHardeningAction = vi.fn(async (): Promise<{ error?: string }> => ({}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/apps/deploy/deploy-behaviour-actions", () => ({
    hardeningAction: async () => ({
        hardening: { readOnly: false, writable: [], refuseRoot: false }
    }),
    setHardeningAction
}));

const { hardeningPlan } = await import("@/lib/deploy/hardening");
const { HardeningCard } = await import("@/app/(app)/apps/deploy/hardening-card");
afterEach(cleanup);

it("stores what was closed, with the folders left writable", async () => {
    const page = render(<HardeningCard applicationId="app-1" canConfigure />, {
        wrapper: MessagesWrapper
    });
    fireEvent.click(await page.findByRole("switch", { name: "Read-only files" }));
    const folders = page.getByLabelText(/Other temporary folders/);
    fireEvent.change(folders, { target: { value: "cache" } });
    expect(page.container.textContent).toContain("Up to 8 full paths");
    fireEvent.change(folders, { target: { value: "/var/cache/nginx/, /app/tmp" } });
    fireEvent.click(page.getByRole("button", { name: /save/i }));
    await waitFor(() =>
        expect(setHardeningAction).toHaveBeenCalledWith("app-1", {
            readOnly: true,
            writable: ["/var/cache/nginx", "/app/tmp"],
            refuseRoot: false
        })
    );
});

it("can be read and not changed without the permission", async () => {
    const page = render(<HardeningCard applicationId="app-1" canConfigure={false} />, {
        wrapper: MessagesWrapper
    });
    const root = await page.findByRole("switch", { name: /run as root/ });
    expect(root.hasAttribute("disabled")).toBe(true);
    expect(page.queryByRole("button", { name: /save/i })).toBeNull();
});

it("takes full paths only, never the kernel's own", () => {
    const ok = (path: string) =>
        hardeningSchema.safeParse({ readOnly: true, writable: [path], refuseRoot: false }).success;
    for (const path of ["/a", "/var/cache", "/app/.next/cache"]) expect(ok(path), path).toBe(true);
    for (const path of ["", "/", "a", "/a/../b", "/..", "/proc/x", "/dev", "/a:b", "/a b"])
        expect(ok(path), path).toBe(false);
    expect(foldersOf(" /a, /b  /c,")).toEqual(["/a", "/b", "/c"]);
});

it("leaves a service open unless asked, and never opens one it cannot read", () => {
    expect(hardeningPlan(null)).toEqual({});
    expect(
        hardeningPlan(JSON.stringify({ readOnly: true, writable: ["/cache"], refuseRoot: true }))
    ).toEqual({ readOnly: { tmpfs: ["/tmp", "/run", "/cache"] }, refuseRoot: true });
    expect(() => storedHardening("{}")).toThrow();
});
