// @vitest-environment jsdom

/**
 * What a project's apps keep in Polaris: whose store a key opens, what a name may
 * be, and the screen somebody looks through it with. The queries themselves need a
 * database and are not run here.
 */

import { MessagesWrapper } from "../setup/i18n";
import * as schema from "@/lib/deploy/app-store/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppStoreSection } from "@/app/(app)/apps/deploy/settings/app-store-section";

const mocks = vi.hoisted(() => ({ environment: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { environment: { findUnique: mocks.environment } } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(44) }) }));

const actions = vi.hoisted(() => ({
    appStoreAction: vi.fn(),
    setAppStoreAction: vi.fn(),
    storedValuesAction: vi.fn(),
    storedValueAction: vi.fn(),
    storedFilesAction: vi.fn(),
    storedFileLinkAction: vi.fn(),
    removeStoredAction: vi.fn(),
    storeConnectionAction: vi.fn(),
    renewStoreKeyAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/deploy/app-store-actions", () => actions);
vi.mock("@/app/(app)/apps/deploy/project-settings", () => ({
    SettingsCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>
}));

const keys = await import("@/lib/deploy/app-store/keys");

const PROJECT = "00000000-0000-4000-8000-000000000001";
const HERE = "00000000-0000-4000-8000-000000000002";
const settings = {
    id: PROJECT,
    environments: [{ id: HERE, name: "Production" }]
} as unknown as ProjectSettingsView;

// Unmounted while the page is still there, the last test's screen included.
afterEach(cleanup);

beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    keys.forgetStoreKeys();
});

describe("a key", () => {
    const answers = (version: number, rotatedAt: Date | null, appStore = true) =>
        mocks.environment.mockResolvedValue({
            storeKeyVersion: version,
            storeKeyRotatedAt: rotatedAt,
            project: { appStore }
        });

    it("opens its own environment", async () => {
        answers(3, null);
        expect(await keys.environmentWithKey(keys.storeKeyOf(HERE, 3))).toBe(HERE);
    });

    it("is refused without asking the database when Polaris did not make it", async () => {
        const real = keys.storeKeyOf(HERE, 0);
        const others = keys.storeKeyOf(PROJECT, 0);
        const mixed = others.slice(0, 27) + real.slice(27);
        for (const key of ["", "pst_x", `${real}x`, mixed])
            expect(await keys.environmentWithKey(key)).toBeNull();
        expect(mocks.environment).not.toHaveBeenCalled();
    });

    it("answers for a day after it is replaced, and no longer", async () => {
        answers(1, new Date(Date.now() - keys.OLD_KEY_MS + 60_000));
        expect(await keys.environmentWithKey(keys.storeKeyOf(HERE, 0))).toBe(HERE);
        keys.forgetStoreKeys();
        answers(1, new Date(Date.now() - keys.OLD_KEY_MS - 1));
        expect(await keys.environmentWithKey(keys.storeKeyOf(HERE, 0))).toBeNull();
    });

    it("stops working when the project turns the store off", async () => {
        answers(0, null, false);
        expect(await keys.environmentWithKey(keys.storeKeyOf(HERE, 0))).toBeNull();
    });
});

describe("a temporary address", () => {
    const soon = Math.ceil(Date.now() / 1000) + 60;
    const signature = keys.linkSignature(HERE, "a/b.pdf", soon);

    it("holds for its file, until its time, and for nothing else", () => {
        expect(keys.linkHolds(HERE, "a/b.pdf", soon, signature)).toBe(true);
        expect(keys.linkHolds(HERE, "a/c.pdf", soon, signature)).toBe(false);
        expect(keys.linkHolds(HERE, "a/b.pdf", soon + 1, signature)).toBe(false);
        expect(keys.linkHolds(PROJECT, "a/b.pdf", soon, signature)).toBe(false);
        const past = soon - 3600;
        expect(keys.linkHolds(HERE, "x", past, keys.linkSignature(HERE, "x", past))).toBe(false);
    });
});

describe("a file name", () => {
    it.each(["a.txt", "a/b c/ñ?.pdf", ".env", "a/...b"])("may be %j", (name) => {
        expect(schema.fileName.safeParse(name).success).toBe(true);
    });
    it.each(["", "/a", "a/", "a//b", "../a", "a/../b", ".", "a\\b", "a\nb", "\ud800"])(
        "may not be %j",
        (name) => {
            expect(schema.fileName.safeParse(name).success).toBe(false);
        }
    );
});

describe("the screen", () => {
    const use = { environmentId: HERE, values: 2, valueBytes: 40, files: 1, fileBytes: 2048 };
    const open = () => render(<AppStoreSection settings={settings} />, { wrapper: MessagesWrapper });

    it("shows nothing to look through until it is on, and turns it on at once", async () => {
        actions.appStoreAction.mockResolvedValue({
            data: { on: false, use: [{ ...use, values: 0, files: 0 }] }
        });
        actions.setAppStoreAction.mockResolvedValue({});
        actions.storedValuesAction.mockResolvedValue({ page: { rows: [], next: null } });
        open();
        const power = await screen.findByRole("switch");
        expect(screen.queryByText("Values")).toBeNull();
        actions.appStoreAction.mockResolvedValue({ data: { on: true, use: [use] } });
        fireEvent.click(power);
        await screen.findByText("No values yet. Your apps write them.");
        expect(actions.setAppStoreAction).toHaveBeenCalledWith({ projectId: PROJECT, on: true });
    });

    it("lists values, reads one, and goes on past the first page", async () => {
        actions.appStoreAction.mockResolvedValue({ data: { on: true, use: [use] } });
        actions.storedValuesAction.mockImplementation(async ({ after }: { after?: string }) => ({
            page: after
                ? { rows: [{ key: "b", size: 4, expiresAt: null }], next: null }
                : { rows: [{ key: "a", size: 4, expiresAt: null }], next: "a" }
        }));
        actions.storedValueAction.mockResolvedValue({ value: { text: '{"x":1}', cut: false } });
        open();
        fireEvent.click(await screen.findByText("Show more"));
        await screen.findByText("b");
        expect(screen.getByText("a")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "See the value of a" }));
        await waitFor(() =>
            expect(actions.storedValueAction).toHaveBeenCalledWith({
                projectId: PROJECT,
                environmentId: HERE,
                name: "a"
            })
        );
    });

    it("puts a file back when it could not be deleted", async () => {
        const file = {
            path: "a.pdf",
            size: 2048,
            contentType: "application/pdf",
            public: false,
            url: null,
            uploadedAt: "2029-05-01T00:00:00.000Z"
        };
        actions.appStoreAction.mockResolvedValue({ data: { on: true, use: [use] } });
        actions.storedValuesAction.mockResolvedValue({ page: { rows: [], next: null } });
        actions.storedFilesAction.mockResolvedValue({ page: { rows: [file], next: null } });
        actions.removeStoredAction.mockResolvedValue({ error: "Could not delete it" });
        open();
        fireEvent.click(await screen.findByText("Files"));
        fireEvent.click(await screen.findByRole("button", { name: "Delete a.pdf" }));
        fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));
        await screen.findByText("Could not delete it");
        await screen.findByText("a.pdf");
    });
});
