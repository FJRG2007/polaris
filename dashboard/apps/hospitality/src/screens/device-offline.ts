"use client";

/**
 * A linked device that opens with the server down. Its screen is outside the
 * signed-in app, so nothing there registers Polaris's service worker: this
 * does, from the device's own page, and asks the worker to keep the page and
 * the build files it runs on. Reloaded with no server, the worker answers with
 * that copy; the menu and the floor it last read come from this device's
 * storage, and the offline queue sends what was taken once the server is back.
 *
 * The worker keeps only `/hospitality-link` itself, never a receipt under it.
 * It needs a secure address (https, as the LAN address is served), so a device
 * on plain http simply gets no copy.
 */

import { useEffect } from "react";

export const DEVICE_PAGE = "/hospitality-link";

/** The build's own scripts and styles this page loaded, to be kept with it. */
export function buildFiles(doc: Pick<Document, "querySelectorAll">, origin: string): string[] {
    const urls = [
        ...[...doc.querySelectorAll<HTMLScriptElement>("script[src]")].map((s) => s.src),
        ...[...doc.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet][href]")].map((l) => l.href)
    ];
    const files = new Set<string>();
    for (const raw of urls) {
        try {
            const url = new URL(raw, origin);
            if (url.origin === origin && url.pathname.startsWith("/_next/static/")) files.add(url.pathname + url.search);
        } catch {
            // Not an address: nothing to keep.
        }
    }
    return [...files];
}

/**
 * Registers the worker and has this page kept. The load that registers it is
 * not one the worker saw, so the page is asked for by message, and its build
 * files are fetched again once the worker controls the page, which keeps them.
 */
export function useDevicePageKept() {
    useEffect(() => {
        if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
        const worker = navigator.serviceWorker;
        let stopped = false;
        const keepFiles = () => {
            if (stopped || !worker.controller) return;
            for (const file of buildFiles(document, window.location.origin)) void fetch(file).catch(() => undefined);
        };
        const hadWorker = Boolean(worker.controller);
        if (!hadWorker) worker.addEventListener("controllerchange", keepFiles, { once: true });
        worker
            .register("/sw.js", { scope: "/" })
            .then(() => worker.ready)
            .then((registration) => {
                if (stopped) return;
                registration.active?.postMessage({ type: "keep-pages", paths: [DEVICE_PAGE] });
            })
            .catch(() => undefined);
        return () => {
            stopped = true;
            worker.removeEventListener("controllerchange", keepFiles);
        };
    }, []);
}
