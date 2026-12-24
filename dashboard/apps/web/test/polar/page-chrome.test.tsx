// @vitest-environment jsdom
/**
 * The header around Polar's own page: the "Ask Polar" button is not offered
 * there, because it would open a second copy of the chat on screen.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

let pathname = "/tasks";
vi.mock("next/navigation", () => ({
    usePathname: () => pathname,
    useRouter: () => ({ push: () => undefined })
}));

afterEach(() => {
    cleanup();
    pathname = "/tasks";
});

const { PolarProvider, PolarToggle, onPolarChat } = await import("@/components/polar/polar-panel");

function header(allowed = true) {
    return render(
        <PolarProvider allowed={allowed}>
            <PolarToggle />
        </PolarProvider>,
        { wrapper: MessagesWrapper }
    );
}

describe("the header's Polar button", () => {
    it("is offered on every other page", () => {
        header();
        expect(screen.getByRole("button", { pressed: false })).toBeTruthy();
    });

    it("is not offered on Polar's own page", () => {
        pathname = "/polar";
        header();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("is not offered to somebody Polar is not open to", () => {
        header(false);
        expect(screen.queryByRole("button")).toBeNull();
    });
});

describe("onPolarChat", () => {
    it("matches Polar's chat alone, so every other page keeps Ask Polar", () => {
        expect(onPolarChat("/polar")).toBe(true);
        for (const pathname of [
            "/polar/settings",
            "/polar/code-review/repositories/1/run",
            "/polar/sessions",
            "/polar/board",
            "/polar/scheduled",
            "/polar/shared/1",
            "/polar/artifacts/1",
            "/polaris-from",
            "/account/polar-tools",
            "/tasks"
        ])
            expect(onPolarChat(pathname)).toBe(false);
    });
});
