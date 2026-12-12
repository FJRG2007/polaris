// @vitest-environment jsdom

/**
 * The encryption card in Drive settings. Pinned: nothing at all while the
 * feature is not served (every install today); the recovery kit is asked for
 * before anything else; the Drive key is created from this device; the switch
 * appears only with both, and a refusal puts it back with the reason; and
 * once on, the card says only Encrypted files is end-to-end encrypted, never
 * a migration's progress that nothing is making.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const fake = vi.hoisted(() => ({
    state: null as null | Record<string, unknown>,
    setUp: "created" as string,
    switchResult: "ok" as string
}));

vi.mock("@/lib/drive/e2ee/key-client", () => ({
    driveState: async () => fake.state,
    setUpDriveKey: async () => fake.setUp,
    setEncryption: async () => fake.switchResult
}));

const { DriveEncryption } = await import("@/app/(app)/drive/settings/drive-encryption");

const ready = () => ({
    userId: "u1",
    served: "on",
    state: "off",
    padding: true,
    hasRecoveryKit: true,
    akVersion: 1,
    items: { plain: 0, sealed: 0, verified: 0, purged: 0 },
    key: { dkVersion: 1, akVersion: 1, signPublicKey: "", hpkePublicKey: "", envelope: "", rootEnvelope: "" }
});

async function show() {
    const view = render(
        <MessagesWrapper>
            <DriveEncryption />
        </MessagesWrapper>
    );
    await act(async () => undefined);
    return view;
}

beforeEach(() => {
    fake.state = ready();
    fake.setUp = "created";
    fake.switchResult = "ok";
});
afterEach(cleanup);

describe("the Drive encryption card", () => {
    it("renders nothing while encrypted Drive is not served", async () => {
        fake.state = { ...ready(), served: "off" };
        const { container } = await show();
        expect(container.textContent).toBe("");
    });

    it("asks for the recovery kit before anything else", async () => {
        fake.state = { ...ready(), hasRecoveryKit: false, key: null };
        await show();
        expect(screen.getByRole("link", { name: "Save recovery kit" }).getAttribute("href")).toBe("/account/security");
        expect(screen.queryByRole("switch")).toBeNull();
        expect(screen.queryByRole("button", { name: "Create Drive key" })).toBeNull();
    });

    it("offers to create the Drive key once the kit is saved, and says why it could not", async () => {
        fake.state = { ...ready(), key: null };
        fake.setUp = "no-account-key";
        await show();
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Drive key" })));
        expect(screen.getByRole("alert").textContent).toMatch(/Unlock your account's encryption key on this device/);
        expect(screen.getByRole("alert").textContent).not.toMatch(/chat/i);
    });

    it("puts the switch back with the reason when turning it on is refused", async () => {
        fake.switchResult = "no-recovery-kit";
        await show();
        const toggle = screen.getByRole("switch", { name: "End-to-end encryption" });
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        await act(async () => fireEvent.click(toggle));
        expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
        expect(screen.getByRole("alert").textContent).toMatch(/recovery kit/);
    });

    it("keeps the switch on and says to clear the encrypted files first when turning it off is refused for them", async () => {
        fake.state = { ...ready(), state: "on" };
        fake.switchResult = "has-files";
        await show();
        await act(async () => fireEvent.click(screen.getByRole("switch", { name: "End-to-end encryption" })));
        expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
        expect(screen.getByRole("alert").textContent).toMatch(/Download what you want to keep/);
        expect(screen.getByRole("link", { name: "Open encrypted files" })).toBeTruthy();
    });

    it("says what is encrypted once on, with no progress line while nothing is migrating", async () => {
        fake.state = { ...ready(), state: "on" };
        await show();
        expect(screen.getByText(/Only files in Encrypted files are end-to-end encrypted/)).toBeTruthy();
        expect(screen.queryByText(/Encrypting your files/)).toBeNull();
        fake.state = { ...ready(), state: "migrating" };
        cleanup();
        await show();
        expect(screen.queryByText(/Encrypting your files/)).toBeNull();
        expect(screen.getByText(/Only files in Encrypted files are end-to-end encrypted/)).toBeTruthy();
    });

    it("shows the progress while a migration has items to encrypt", async () => {
        fake.state = { ...ready(), state: "migrating", items: { plain: 3, sealed: 1, verified: 4, purged: 2 } };
        await show();
        expect(screen.getByText("Encrypting your files: 6 of 10 done.")).toBeTruthy();
        expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
});
