/**
 * The Shared screen narrowed to one organization: it names that organization,
 * says nothing about what the reader shared, and leads back to the whole list.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { SharedItem } from "@/lib/drive-sharing";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "33333333-3333-4333-8333-333333333333";
const OTHER_ORG = "44444444-4444-4444-8444-444444444444";

const listSharedWithMe = vi.fn(async (): Promise<SharedItem[]> => []);
const listSharedByMe = vi.fn(async (): Promise<SharedItem[]> => []);

vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
vi.mock("@/lib/drive-invites", () => ({ claimDriveInvites: async () => 0 }));
vi.mock("@/lib/drive-sharing", () => ({ listSharedWithMe, listSharedByMe }));
vi.mock("../../src/app/(app)/drive/sharing-actions", () => ({ stopSharingAction: vi.fn() }));
vi.mock("@/lib/i18n/request", async () => {
    const { default: drive } = await import("../../messages/en-US/drive.json");
    const read = (key: string) =>
        key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], drive);
    return {
        getTranslations:
            async () =>
            (key: string, values: Record<string, string> = {}) =>
                String(read(key)).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "")
    };
});

const { default: DriveSharedPage } = await import("../../src/app/(app)/drive/shared/page");

function item(name: string, over: Partial<SharedItem> = {}): SharedItem {
    return {
        id: name,
        connectionId: "c1",
        path: name,
        name,
        role: "viewer",
        actions: ["read", "download"],
        note: null,
        expiresAt: null,
        sharedAt: "2026-12-01T00:00:00.000Z",
        owner: { type: "org", id: OTHER_ORG, name: "Globex" },
        blocked: false,
        ...over
    };
}

async function page(query: Record<string, string> = {}): Promise<string> {
    const screen = await DriveSharedPage({ searchParams: Promise.resolve(query) });
    return renderToStaticMarkup(<MessagesWrapper>{screen}</MessagesWrapper>);
}

beforeEach(() => {
    listSharedWithMe.mockResolvedValue([
        item("through-acme", { via: { type: "org", id: ORG, name: "Acme" } }),
        item("to-me")
    ]);
    listSharedByMe.mockResolvedValue([
        item("given-away", { recipient: { type: "user", id: "ben", name: "Ben" } })
    ]);
});

describe("the Shared screen", () => {
    it("shows both lists when nothing narrows it", async () => {
        const html = await page();
        for (const name of ["through-acme", "to-me", "given-away", "Shared by me"])
            expect(html).toContain(name);
    });

    it("names the organization it is narrowed to, and leads back to everything", async () => {
        const html = await page({ org: ORG });
        expect(html).toContain("Shared with Acme");
        expect(html).toContain("through-acme");
        expect(html).not.toContain("to-me");
        expect(html).toContain('href="/drive/shared"');
        expect(html).not.toContain("Shared by me");
        expect(html).not.toContain("Nothing yet");
    });

    it("shows everything when that organization holds nothing for the reader", async () => {
        const html = await page({ org: OTHER_ORG });
        expect(html).toContain("to-me");
        expect(html).toContain("given-away");
    });
});
