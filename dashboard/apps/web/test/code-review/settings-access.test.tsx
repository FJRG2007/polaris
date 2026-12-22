/**
 * Who the settings layout lets in: code review opens on `agents.read` alone,
 * with nothing else of Polar's listed for somebody Polar is closed to.
 */

import type { ReactElement, ReactNode } from "react";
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
vi.mock("@/app/(app)/polar/settings/settings-sidebar", () => ({
    SettingsWithSidebar: () => null
}));

import Layout from "@/app/(app)/polar/settings/layout";
import { navigationEntries } from "@/lib/search/entries";

async function sidebar() {
    const page = (await Layout({ children: null })) as ReactElement<{
        children: ReactElement<{ sections: string[]; chat: boolean; children: ReactNode }>;
    }>;
    return page.props.children.props;
}

beforeEach(() => {
    state.use = true;
    state.held = [];
});

describe("Polar's settings for somebody Polar is closed to", () => {
    it("opens code review alone, with no way back to a chat they cannot open", async () => {
        state.use = false;
        state.held = ["agents.read", "agents.manage"];
        const { sections, chat } = await sidebar();
        expect(sections).toEqual(["code-review"]);
        expect(chat).toBe(false);
    });

    it("turns away somebody without either", async () => {
        state.use = false;
        await expect(sidebar()).rejects.toThrow("redirect:/home");
    });

    it("leaves the rest of the settings as they were for somebody with Polar", async () => {
        const { sections, chat } = await sidebar();
        expect(sections).toContain("memory");
        expect(sections).not.toContain("code-review");
        expect(chat).toBe(true);
    });
});

describe("finding code review in the search", () => {
    const polar = (held: string[]) =>
        navigationEntries(false, ["home"], { held, installed: [] })
            .map((entry) => entry.href)
            .filter((href) => href.startsWith("/polar"));

    it("lists its pages, and none of Polar's own, on agents.read alone", () => {
        const found = polar(["agents.read"]);
        expect(found).toContain("/polar/settings/code-review/runs");
        expect(found.every((href) => href.startsWith("/polar/settings/code-review"))).toBe(true);
    });

    it("lists nothing without it", () => {
        expect(polar([])).toEqual([]);
    });
});
