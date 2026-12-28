// @vitest-environment jsdom

/**
 * "Share to a TV" in the top bar: drawn only for somebody with a Polaris TV,
 * and opening it offers the share buttons of each one.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/i18n/client-namespaces", () => ({
    ClientMessages: ({ children }: { children: React.ReactNode }) => children
}));
vi.mock("../../../src/components/cast/tv-show-buttons", () => ({
    TvShowButtons: ({ keyId }: { keyId: string }) => <p>buttons for {keyId}</p>
}));

const { HeaderCastButton } = await import("../../../src/components/cast/header-cast-button");

function answer(devices: unknown[]): void {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ devices }), { status: 200 }))
    );
}

afterEach(() => {
    cleanup();
    sessionStorage.clear();
    vi.unstubAllGlobals();
});

describe("Share to a TV in the top bar", () => {
    it("is not drawn for somebody without a Polaris TV", async () => {
        answer([{ id: "cast:1", name: "Speaker", transport: "cast" }]);
        const { container } = render(<HeaderCastButton />);
        await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/cast/devices?only=polaris"));
        expect(container.innerHTML).toBe("");
    });

    it("offers each of the account's TVs once opened", async () => {
        answer([{ id: "polaris:key-1", name: "Living room", transport: "polaris" }]);
        render(<HeaderCastButton />);
        await userEvent.click(await screen.findByRole("button", { name: "header.label" }));
        expect(await screen.findByText("Living room")).toBeTruthy();
        expect(screen.getByText("buttons for key-1")).toBeTruthy();
    });
});
