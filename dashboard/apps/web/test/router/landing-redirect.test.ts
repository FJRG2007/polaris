/**
 * /router is the overview now. A link made while the Linux machine's screen lived
 * there (`/router?host=<id>`) lands on that machine at /router/linux; a plain
 * visit stays on the overview.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
});
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/session", () => ({
    requireAdmin: vi.fn(async () => ({})),
    requireUser: vi.fn(async () => ({}))
}));
let reach: "admin" | "shared" | null = "admin";
vi.mock("@/lib/connectivity/access", () => ({ connectivityReach: async () => reach }));
vi.mock("@/app/(app)/router/overview-view", () => ({ OverviewSection: () => null }));

const { default: RouterPage } = await import("@/app/(app)/router/page");

const HOST = "0190f1c2-0000-7000-8000-00000000000a";

beforeEach(() => {
    redirect.mockClear();
    reach = "admin";
});

describe("/router", () => {
    it("sends a link to one machine to the Linux machine screen", async () => {
        await expect(RouterPage({ searchParams: Promise.resolve({ host: HOST }) })).rejects.toThrow(
            `redirect:/router/linux?host=${HOST}`
        );
    });

    it("stays on the overview without a machine", async () => {
        await RouterPage({ searchParams: Promise.resolve({}) });
        expect(redirect).not.toHaveBeenCalled();
    });

    it("lands somebody given only the connectivity record on it", async () => {
        reach = "shared";
        await expect(RouterPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
            "redirect:/router/connectivity"
        );
    });

    it("ignores a host that is not an id", async () => {
        await RouterPage({ searchParams: Promise.resolve({ host: "../../evil" }) });
        expect(redirect).not.toHaveBeenCalled();
    });
});
