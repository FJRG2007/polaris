// @vitest-environment jsdom
/**
 * The public Get-help invite card: an http origin cannot open the desktop
 * app so it says so instead of offering a dead link, a route that never
 * answers reads as unreachable rather than hanging on "checking", and an
 * https origin with a code gets a working `polaris://help/...` deep link.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const { InviteCard } = await import("../../src/app/(public)/h/invite-card");

/** `use(downloads)` suspends on mount, so the initial commit needs an async act. */
async function show(url: string, route: string | null) {
    const parsed = new URL(url);
    Object.defineProperty(window, "location", {
        configurable: true,
        value: { origin: parsed.origin, hash: parsed.hash, search: parsed.search }
    });
    await act(async () => {
        render(
            <MessagesWrapper>
                <InviteCard
                    downloads={Promise.resolve([])}
                    os="windows"
                    releases="https://example.com/releases"
                    route={route}
                />
            </MessagesWrapper>
        );
    });
}

afterEach(cleanup);

describe("the public get-help invite card", () => {
    it("warns instead of linking when the page itself was reached over http", async () => {
        await show("http://192.168.1.10:3000/h#123456789", null);
        expect(
            screen.getByText(
                "This link is not https, so it cannot open the app. If your app already uses 192.168.1.10:3000, type the code there under Get help. If not, ask for an https link."
            )
        ).toBeTruthy();
        expect(screen.queryByRole("link", { name: "Open in Polaris" })).toBeNull();
    });

    it("reads as unreachable when no installed app answers the invite route", async () => {
        await show(
            "https://polaris.example.com/h?i=0190b9f6-0000-7000-8000-000000000001.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa#123456789",
            null
        );
        expect(screen.getByRole("alert").textContent).toBe(
            "We could not check this invite. Check your connection and reload."
        );
    });

    it("opens the desktop app through an https deep link once a code is linked", async () => {
        await show("https://polaris.example.com/h#123456789", null);
        const link = screen.getByRole("link", { name: "Open in Polaris" });
        expect(link.getAttribute("href")).toBe("polaris://help/polaris.example.com/123456789");
    });
});
