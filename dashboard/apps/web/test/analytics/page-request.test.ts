/**
 * A view is a top-level document navigation. These are the header sets a browser
 * really sends for the requests that were being counted as pages.
 */

import { describe, expect, it } from "vitest";
import { markFor } from "@/lib/analytics-marks";
import { reclassify } from "@/lib/analytics-regroup";
import { appAgentResolver, isPagePath, isPageView } from "@/lib/analytics-page-request";

const get = (path: string, headers: Record<string, string> = {}, status = 200) => ({
    method: "GET",
    path,
    status,
    headers
});

const NAVIGATION = {
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-user": "?1",
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8",
    "content-type": "text/html; charset=utf-8"
};

describe("which requests are page views", () => {
    it("counts a document navigation", () => {
        expect(isPageView(get("/tasks/t/abc", NAVIGATION))).toBe(true);
    });

    it("counts a request of a log that kept no headers by its path alone", () => {
        expect(isPageView(get("/pricing"))).toBe(true);
        expect(isPageView({ method: "GET", path: "/pricing", status: 200 })).toBe(true);
    });

    it("never counts a Next.js link prefetch", () => {
        const prefetch = {
            rsc: "1",
            "next-router-prefetch": "1",
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            accept: "*/*"
        };
        expect(isPageView(get("/calendar/e/9f2?_rsc=1abcd", prefetch))).toBe(false);
        // Only the headers, no query string: still not a page.
        expect(isPageView(get("/calendar/e/9f2", prefetch))).toBe(false);
        // Only the query string, an older log that kept no headers.
        expect(isPageView(get("/game-servers/9f2?_rsc=zz1"))).toBe(false);
        expect(isPageView(get("/x?a=1&_rsc=zz1"))).toBe(false);
    });

    it("never counts a browser prefetch or prerender, whichever header says so", () => {
        expect(isPageView(get("/a", { ...NAVIGATION, purpose: "prefetch" }))).toBe(false);
        expect(isPageView(get("/a", { ...NAVIGATION, "sec-purpose": "prefetch;prerender" }))).toBe(false);
        expect(isPageView(get("/a", { ...NAVIGATION, "sec-purpose": "prefetch" }))).toBe(false);
    });

    it("never counts a fetch, an iframe or an image", () => {
        expect(isPageView(get("/api-ish", { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }))).toBe(false);
        expect(isPageView(get("/embed", { ...NAVIGATION, "sec-fetch-dest": "iframe" }))).toBe(false);
        expect(isPageView(get("/pic", { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" }))).toBe(false);
        expect(isPageView(get("/x", { ...NAVIGATION, "sec-fetch-mode": "cors" }))).toBe(false);
    });

    it("never counts what answered with something that is not a page", () => {
        expect(isPageView(get("/export", { "content-type": "application/json" }))).toBe(false);
        expect(isPageView(get("/feed", { accept: "*/*", "content-type": "application/xml" }))).toBe(false);
    });

    it("never counts the manifest, icons, the service worker or machinery", () => {
        for (const path of [
            "/manifest.webmanifest",
            "/manifest.json",
            "/sw.js",
            "/favicon.ico",
            "/icon.svg",
            "/robots.txt",
            "/sitemap.xml",
            "/_next/static/chunks/main.js",
            "/api/health",
            "/.well-known/security.txt"
        ])
            expect(isPageView(get(path, NAVIGATION)), path).toBe(false);
        expect(isPagePath("/blog/how-we-ship?utm_source=x")).toBe(true);
    });

    it("never counts a redirect, an error or a write", () => {
        expect(isPageView(get("/a", NAVIGATION, 308))).toBe(false);
        expect(isPageView(get("/a", NAVIGATION, 404))).toBe(false);
        expect(isPageView({ ...get("/a", NAVIGATION), method: "POST" })).toBe(false);
    });
});

describe("stored events are cleaned without being deleted", () => {
    const grouping = { collapse: true, patterns: [] as string[] };

    it("sets a manifest apart as a resource", () => {
        expect(reclassify({ kind: "pageview", path: "/manifest.webmanifest", rawPath: null }, grouping)).toEqual({
            kind: "resource"
        });
    });

    it("refiles an id path and keeps the address it had", () => {
        expect(
            reclassify({ kind: "pageview", path: "/tasks/t/cm0abc123def456ghi789jkl0", rawPath: null }, grouping)
        ).toEqual({ path: "/tasks/t/:id", rawPath: "/tasks/t/cm0abc123def456ghi789jkl0" });
    });

    it("leaves a right row, a custom event and a site that does not fold alone", () => {
        expect(reclassify({ kind: "pageview", path: "/about", rawPath: null }, grouping)).toBeNull();
        expect(reclassify({ kind: "event", path: "/x/1", rawPath: null }, grouping)).toBeNull();
        expect(
            reclassify(
                { kind: "pageview", path: "/tasks/t/cm0abc123def456ghi789jkl0", rawPath: null },
                { collapse: false, patterns: [] }
            )
        ).toBeNull();
    });
});

describe("browser and system marks", () => {
    it("finds a mark for every name the readers give", () => {
        const browsers: Record<string, string> = {
            Chrome: "chrome",
            "Chrome Mobile": "chrome",
            Edge: "edge",
            "Microsoft Edge": "edge",
            Firefox: "firefox",
            Safari: "safari",
            "Mobile Safari": "safari",
            Opera: "opera",
            Brave: "brave",
            "Samsung Internet": "samsung",
            Vivaldi: "vivaldi",
            "Chrome 152": "chrome"
        };
        for (const [name, file] of Object.entries(browsers)) expect(markFor("browser", name), name).toBe(file);
        const systems: Record<string, string> = {
            Windows: "windows",
            "Windows 11": "windows",
            macOS: "macos",
            "Mac OS X": "macos",
            iOS: "ios",
            iPadOS: "ios",
            Android: "android",
            Linux: "linux",
            Ubuntu: "ubuntu",
            Fedora: "fedora",
            OpenBSD: "openbsd",
            Debian: "linux"
        };
        for (const [name, file] of Object.entries(systems)) expect(markFor("os", name), name).toBe(file);
    });

    it("has no mark for what it does not know", () => {
        expect(markFor("browser", "Unknown")).toBeNull();
        expect(markFor("os", "Unknown")).toBeNull();
        expect(markFor("os", null)).toBeNull();
    });
});

describe("the phone app's page loads its service worker sends", () => {
    const bare = "Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36";
    const app = `${bare} PolarisMobile/0.1.5 (Android)`;
    const entry = (userAgent: string, ip = "203.0.113.9", host = "polaris.example") => ({ host, ip, userAgent });

    it("are the app's where the same address asked that host with the marked agent", () => {
        const resolve = appAgentResolver([entry(app)]);
        expect(resolve(entry(bare))).toBe(app);
        expect(resolve(entry(app))).toBe(app);
    });

    it("leaves a plain WebView as it is from another address or on another host", () => {
        const resolve = appAgentResolver([entry(app)]);
        expect(resolve(entry(bare, "198.51.100.7"))).toBe(bare);
        expect(resolve(entry(bare, "203.0.113.9", "shop.example"))).toBe(bare);
        expect(appAgentResolver([])(entry(bare))).toBe(bare);
    });
});
