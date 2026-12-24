/**
 * Who code review lets in: runs, orchestration and defaults open on
 * `agents.read` alone, so a run's notification never lands on a redirect.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ use: true, held: [] as string[] }));
vi.mock("next/navigation", () => ({
    redirect: (href: string) => {
        throw new Error(`redirect:${href}`);
    }
}));
vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "user-1", isAdmin: false }),
    homePathForUser: async () => "/home",
    sessionCan: async (_user: unknown, permission: string) => state.held.includes(permission)
}));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: state.use, connectors: true, servers: true })
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

import { navigationEntries } from "@/lib/search/entries";
import { requireCodeReviewReader } from "@/app/(app)/polar/code-review/access";

beforeEach(() => {
    state.use = true;
    state.held = [];
});

describe("who the code review section lets in", () => {
    it("opens for somebody Polar is closed to who reads agents", async () => {
        state.use = false;
        state.held = ["agents.read"];
        await expect(requireCodeReviewReader()).resolves.toMatchObject({ polar: false });
    });

    it("turns away somebody without either", async () => {
        state.use = false;
        await expect(requireCodeReviewReader()).rejects.toThrow("redirect:/home");
    });

    it("sends somebody with Polar but no agents back to it", async () => {
        await expect(requireCodeReviewReader()).rejects.toThrow("redirect:/polar");
    });
});

describe("finding code review in the search", () => {
    const polar = (held: string[]) =>
        navigationEntries(false, ["home"], { held, installed: [] })
            .map((entry) => entry.href)
            .filter((href) => href.startsWith("/polar"));

    it("lists its pages, and none of Polar's own, on agents.read alone", () => {
        const found = polar(["agents.read"]);
        expect(found).toContain("/polar/code-review/runs");
        expect(found.every((href) => href.startsWith("/polar/code-review/"))).toBe(true);
    });

    it("lists nothing without it", () => {
        expect(polar([])).toEqual([]);
    });
});
