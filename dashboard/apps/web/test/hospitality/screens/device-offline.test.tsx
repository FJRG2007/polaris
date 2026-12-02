// @vitest-environment jsdom
/**
 * A linked device registers Polaris's service worker from its own page (it is
 * outside the signed-in app, which is where the worker is otherwise
 * registered), asks it to keep `/hospitality-link`, and fetches its build
 * files again once the worker controls the page, so a reload with the server
 * down opens the device's screen.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFiles, DEVICE_PAGE, useDevicePageKept } from "@polaris-app/hospitality/src/screens/device-offline";

function Page() {
    useDevicePageKept();
    return null;
}

/** A browser's service worker container, as far as the hook uses it. */
function fakeWorker(controlled: boolean) {
    const listeners = new Map<string, () => void>();
    const post = vi.fn();
    const container = {
        controller: controlled ? {} : null,
        register: vi.fn(async () => ({})),
        ready: Promise.resolve({ active: { postMessage: post } }),
        addEventListener: (name: string, run: () => void) => listeners.set(name, run),
        removeEventListener: (name: string) => listeners.delete(name)
    };
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
    return { container, post, fire: (name: string) => listeners.get(name)?.() };
}

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "serviceWorker");
    document.head.innerHTML = "";
});

describe("buildFiles", () => {
    it("lists this build's scripts and styles on this origin, nothing else", () => {
        document.head.innerHTML = [
            '<script src="/_next/static/chunks/main-1.js"></script>',
            '<script src="/_next/static/chunks/main-1.js"></script>',
            '<script src="https://cdn.example/_next/static/x.js"></script>',
            '<script src="/api/hospitality/x"></script>',
            '<link rel="stylesheet" href="/_next/static/css/app.css?v=2">',
            '<link rel="icon" href="/_next/static/icon.png">'
        ].join("");
        expect(buildFiles(document, window.location.origin)).toEqual(["/_next/static/chunks/main-1.js", "/_next/static/css/app.css?v=2"]);
    });
});

describe("useDevicePageKept", () => {
    it("registers the worker and asks it to keep the device's page", async () => {
        vi.stubGlobal("isSecureContext", true);
        const { container, post } = fakeWorker(true);
        render(<Page />);
        await vi.waitFor(() => expect(post).toHaveBeenCalledWith({ type: "keep-pages", paths: [DEVICE_PAGE] }));
        expect(container.register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
        expect(DEVICE_PAGE).toBe("/hospitality-link");
    });

    it("on the first load, fetches the build files again once the worker controls the page", async () => {
        vi.stubGlobal("isSecureContext", true);
        const fetched = vi.fn(async () => new Response(""));
        vi.stubGlobal("fetch", fetched);
        document.head.innerHTML = '<script src="/_next/static/chunks/app-9.js"></script>';
        const worker = fakeWorker(false);
        render(<Page />);
        expect(fetched).not.toHaveBeenCalled();
        worker.container.controller = {};
        worker.fire("controllerchange");
        expect(fetched).toHaveBeenCalledWith("/_next/static/chunks/app-9.js");
    });

    it("does nothing on an address that is not secure, where there is no worker to have", () => {
        vi.stubGlobal("isSecureContext", false);
        const { container } = fakeWorker(true);
        render(<Page />);
        expect(container.register).not.toHaveBeenCalled();
    });
});
