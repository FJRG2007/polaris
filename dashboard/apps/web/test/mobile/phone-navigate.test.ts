// @vitest-environment jsdom
/**
 * A notification tapped or a call answered in the phone app opens its page
 * through the page's own router (BUG-0216): the app calls the hook and loads
 * the address over the page only when the hook is absent.
 */

import { onPhoneNavigate } from "@/lib/mobile-bridge";
import { afterEach, describe, expect, it, vi } from "vitest";

type Hooked = { polarisMobile?: unknown; __polarisMobileNavigate?: (path: unknown) => void };
const page = window as unknown as Hooked;

afterEach(() => {
    delete page.polarisMobile;
    delete page.__polarisMobileNavigate;
});

describe("onPhoneNavigate", () => {
    it("hands the app's paths to the router, and nothing that is not a path here", () => {
        page.polarisMobile = {};
        const open = vi.fn();
        const release = onPhoneNavigate(open);
        page.__polarisMobileNavigate!("/chat/c/c1?answer=1");
        page.__polarisMobileNavigate!("//elsewhere.example/x");
        page.__polarisMobileNavigate!("https://elsewhere.example/");
        page.__polarisMobileNavigate!(42);
        expect(open.mock.calls).toEqual([["/chat/c/c1?answer=1"]]);
        release();
        expect(page.__polarisMobileNavigate).toBeUndefined();
    });

    it("is absent in a browser, so nothing outside the app can call it", () => {
        const release = onPhoneNavigate(vi.fn());
        expect(page.__polarisMobileNavigate).toBeUndefined();
        release();
        expect(page.__polarisMobileNavigate).toBeUndefined();
    });

    it("leaves a newer hook in place when an older one is released", () => {
        page.polarisMobile = {};
        const first = onPhoneNavigate(vi.fn());
        const second = vi.fn();
        onPhoneNavigate(second);
        first();
        page.__polarisMobileNavigate!("/notes");
        expect(second).toHaveBeenCalledWith("/notes");
    });
});
