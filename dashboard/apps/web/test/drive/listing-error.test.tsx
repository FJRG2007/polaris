// @vitest-environment jsdom

/**
 * A folder that would not open leaves a way out on the panel itself: up one
 * folder, back to wherever the reader came from, and - for a server enrolled
 * without root - the sentence that says so and the server's page.
 */

import { MessagesWrapper, withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ListingFailure } from "@/app/(app)/drive/types";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const back = vi.fn();
vi.mock("next/navigation", () => ({
    useRouter: () => ({ back, push: vi.fn(), prefetch: vi.fn() })
}));

const setStorageAddressAction = vi.fn();
vi.mock("@/app/(app)/admin/uploads/actions", () => ({ setStorageAddressAction }));

const { ListingError } = await import("@/app/(app)/drive/listing-error");

afterEach(() => {
    cleanup();
    back.mockReset();
});

const refused = (extra: Partial<ListingFailure> = {}): ListingFailure => ({
    reason: "You do not have permission to open this folder.",
    hint: null,
    detail: null,
    retryable: false,
    ...extra
});

function panel(
    error: ListingFailure,
    upHref: string | null,
    serverHref: string | null = null,
    onRetry: () => void = () => undefined
) {
    return (
        <MessagesWrapper>
            <ListingError error={error} onRetry={onRetry} upHref={upHref} serverHref={serverHref} />
        </MessagesWrapper>
    );
}

describe("a folder that would not open", () => {
    it("says why and offers the folder above and the way back", () => {
        render(panel(refused(), "/drive?c=host%3Ah1&p=var"));
        expect(screen.getByRole("alert").textContent).toContain("permission");
        expect(screen.getByRole("link", { name: "Up one folder" }).getAttribute("href")).toBe(
            "/drive?c=host%3Ah1&p=var"
        );
        fireEvent.click(screen.getByRole("button", { name: "Go back" }));
        expect(back).toHaveBeenCalledOnce();
    });

    it("offers no retry for a refusal that would answer the same", () => {
        render(panel(refused(), null));
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        expect(screen.queryByRole("link", { name: "Up one folder" })).toBeNull();
    });

    it("names the missing root access and links the server", () => {
        render(panel(refused({ noRoot: true }), null, "/apps/servers/h1"));
        expect(screen.getByRole("alert").textContent).toContain("without root access");
        expect(screen.getByRole("link", { name: "Open server" }).getAttribute("href")).toBe(
            "/apps/servers/h1"
        );
    });

    it("folds the device's own words away", () => {
        render(panel(refused({ detail: "EACCES: /root" }), null));
        expect(screen.getByText("Technical details")).toBeTruthy();
        expect(screen.getByText("EACCES: /root")).toBeTruthy();
    });

    // BUG-0083: a NAS that renamed itself was refused in Drive with the
    // connection's own words, and nothing on the screen could end it.
    const STORAGE = "018f2b7a-0000-7000-8000-0000000000f6";

    it("lets an administrator say a renamed device is theirs, then reads again", async () => {
        const onRetry = vi.fn();
        setStorageAddressAction.mockResolvedValueOnce({ view: { id: STORAGE, signIn: null } });
        render(
            panel(
                refused({
                    reason: "raw words",
                    detail: null,
                    notConfirmed: {
                        canConfirm: true,
                        connectionId: STORAGE,
                        device: "UNAS-63F86E5350",
                        address: "192.0.2.21"
                    }
                }),
                null,
                null,
                onRetry
            )
        );
        const alert = screen.getByRole("alert").textContent ?? "";
        expect(alert).toContain("a different device answers at its address");
        expect(alert).toContain("UNAS-63F86E5350 answers at 192.0.2.21");
        expect(alert).not.toContain("raw words");
        expect(screen.getByRole("link", { name: "Storage settings" }).getAttribute("href")).toBe(
            "/admin/uploads"
        );
        fireEvent.click(screen.getByRole("button", { name: "This is my UNAS-63F86E5350" }));
        await waitFor(() => expect(onRetry).toHaveBeenCalledOnce());
        expect(setStorageAddressAction).toHaveBeenCalledWith({
            id: STORAGE,
            address: "192.0.2.21",
            accept: true
        });
    });

    it("says so when the confirmed device still will not sign in", async () => {
        const onRetry = vi.fn();
        setStorageAddressAction.mockResolvedValueOnce({
            view: {
                id: STORAGE,
                signIn: {
                    cause: "auth",
                    address: null,
                    device: null,
                    at: "2026-11-29T00:00:00.000Z"
                }
            }
        });
        render(
            panel(
                refused({
                    notConfirmed: {
                        canConfirm: true,
                        connectionId: STORAGE,
                        device: null,
                        address: "192.0.2.21"
                    }
                }),
                null,
                null,
                onRetry
            )
        );
        fireEvent.click(screen.getByRole("button", { name: "This is my 192.0.2.21" }));
        expect(await screen.findByText(/still does not sign in/)).toBeTruthy();
        expect(onRetry).not.toHaveBeenCalled();
    });

    it("tells anybody else who to ask, with no device and no button", () => {
        render(
            panel(
                refused({ notConfirmed: { canConfirm: false, admins: ["Ana Ruiz", "Leo Park"] } }),
                null
            )
        );
        expect(screen.getByRole("alert").textContent).toContain("Ask Ana Ruiz, Leo Park.");
        expect(screen.queryByRole("button", { name: /This is my/ })).toBeNull();
        expect(screen.queryByRole("link", { name: "Storage settings" })).toBeNull();
    });

    it("is said in Spanish", () => {
        render(
            withMessages(
                <ListingError
                    error={refused({ notConfirmed: { canConfirm: false, admins: [] } })}
                    onRetry={() => undefined}
                    upHref={null}
                    serverHref={null}
                />,
                "es-ES"
            )
        );
        expect(screen.getByRole("alert").textContent).toContain(
            "otro dispositivo responde en su dirección"
        );
    });
});
