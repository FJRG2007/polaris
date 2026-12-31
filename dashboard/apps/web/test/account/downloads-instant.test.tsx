// @vitest-environment jsdom

/**
 * The "Polaris for phones" card on Downloads drew its skeleton for seconds:
 * its files waited on GitHub's release list (up to three pages, six seconds)
 * and on Google Play and F-Droid (five seconds) every time a cache's lifetime
 * ran out, because the cache blocked on expiry. A list already held is now what
 * the card draws, at once, and the lookups happen behind it - one per upstream
 * however many people open the page.
 *
 * Even then the whole card body - the Android row, the iOS row, every
 * description and button - waited behind a Suspense boundary for that answer
 * (BUG-0260). The card is now drawn whole in the first paint; only the version
 * and the links wait, the version filled in from what this browser saw last.
 */

import type { AppLookup } from "@/lib/app-releases";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesWrapper, withMessages } from "../setup/i18n";
import { MobileMethods } from "@polaris/ui/account-downloads/mobile-methods";
import { IosFilesOffer } from "@polaris/ui/account-downloads/ios-files-offer";
import { AndroidFiles, DesktopFiles } from "@/components/app-download";
import { LiveAndroidFiles, LiveFiles } from "@/components/app-download-offers";
import { LiveDeckFile } from "@polaris/ui/account-downloads/deck-card";

const REPO = "example/phones";

const releases = [
    {
        tag_name: "android-v0.1.17",
        html_url: `https://github.com/${REPO}/releases/tag/android-v0.1.17`,
        published_at: "2026-11-20T10:00:00Z",
        assets: [
            {
                name: "polaris-android.apk",
                browser_download_url: `https://github.com/${REPO}/releases/download/android-v0.1.17/polaris-android.apk`
            }
        ]
    }
];

/** An upstream that never answers: anything that waits on it never resolves. */
const hanging = () => new Promise<never>(() => undefined);

/** Resolves "waited" after enough microtask turns for a cached answer to land,
 *  but long before any network could. */
async function waited(): Promise<"waited"> {
    for (let turn = 0; turn < 200; turn++) await Promise.resolve();
    return "waited";
}

/** What the phones card's lookups settle to, as its client list receives them. */
async function settled(card: ReturnType<typeof AndroidFiles>) {
    const props = card.props as {
        lookup: Promise<AppLookup>;
        stores: Promise<{ play: string | null; fdroid: string | null }>;
    };
    const [lookup, stores] = await Promise.all([props.lookup, props.stores]);
    return { download: lookup.download, reached: lookup.reached, stores };
}

/** A release as the lists draw it, `name` being its one file. */
function release(version: string, name = "polaris-android.apk") {
    const tag = `${name.endsWith(".apk") ? "android" : "desktop"}-v${version}`;
    return {
        url: `https://github.com/example/x/releases/tag/${tag}`,
        version,
        files: [{ name, url: `https://github.com/example/x/releases/download/${tag}/${name}` }]
    };
}

/** A storage of its own: the test environment's may be missing or shared. */
function memoryStorage(): Storage {
    const items = new Map<string, string>();
    return {
        get length() {
            return items.size;
        },
        key: (index: number) => Array.from(items.keys())[index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, String(value)),
        removeItem: (key: string) => void items.delete(key),
        clear: () => items.clear()
    };
}

beforeEach(() => {
    Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("the phones card on Downloads", () => {
    it("draws the release it last saw at once, while GitHub and the stores are asked again behind it", async () => {
        vi.useFakeTimers({ now: new Date("2026-11-28T09:00:00Z") });
        let up = true;
        const fetching = vi.fn(async (url: string) => {
            if (!up) return hanging();
            if (url.startsWith("https://api.github.com/")) {
                return { ok: true, status: 200, headers: new Headers({ etag: '"r1"' }), json: async () => releases };
            }
            return { ok: false, status: 404, headers: new Headers(), body: null };
        });
        vi.stubGlobal("fetch", fetching);

        // A first viewer, with nothing held yet.
        const first = await settled(AndroidFiles({ repo: REPO }));
        expect(first.download?.version).toBe("0.1.17");
        const asked = fetching.mock.calls.length;

        // Past every lifetime - two minutes for releases, six hours for stores -
        // and with every upstream hanging.
        vi.advanceTimersByTime(7 * 60 * 60 * 1000);
        up = false;

        const viewers = Array.from({ length: 100 }, () => settled(AndroidFiles({ repo: REPO })));
        const outcome = await Promise.race([Promise.all(viewers), waited()]);

        expect(outcome).not.toBe("waited");
        const cards = outcome as Awaited<ReturnType<typeof settled>>[];
        expect(cards.every((card) => card.download?.version === "0.1.17")).toBe(true);
        expect(cards.every((card) => card.reached)).toBe(true);

        // One refresh per upstream for the hundred: GitHub, Play, F-Droid.
        const again = fetching.mock.calls.slice(asked).map(([url]) => new URL(url).host);
        expect(again.sort()).toEqual(["api.github.com", "f-droid.org", "play.google.com"]);
    });
});

describe("the download cards before anything has answered", () => {
    // The desktop card shows the rows of the system it detects, and jsdom names
    // the system the tests run on: pinned to Windows, so the .exe rows are the
    // ones on screen on a Linux runner as much as on a Windows machine.
    beforeEach(() => {
        vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        );
    });

    it("draw every row, label and button with every upstream hanging", () => {
        vi.stubGlobal("fetch", vi.fn(hanging));
        // Returned synchronously: there is nothing for the page to wait on.
        const phones = AndroidFiles({ repo: "example/hanging" });
        const desktop = DesktopFiles({ repo: "example/hanging" });
        const html = renderToStaticMarkup(
            withMessages(
                <>
                    {phones}
                    {desktop}
                </>
            )
        );

        expect(html).toContain("APK file");
        expect(html).toContain("The app offers each new version itself.");
        expect(html).toContain("What changed");
        expect(html).toContain("Checking the latest version");
        // The buttons are there, and cannot be pressed yet.
        expect(html).toMatch(/<button[^>]*disabled[^>]*aria-busy="true"/);
        expect(html).not.toContain("polaris-android.apk");
    });

    it("show the version this browser saw last before the network answers", async () => {
        window.localStorage.setItem(
            "polaris.downloads.example/cached:android",
            JSON.stringify({ download: release("0.1.19"), reached: true })
        );
        render(<LiveAndroidFiles repo="example/cached" lookup={hanging()} stores={hanging()} />, {
            wrapper: MessagesWrapper
        });

        expect(await screen.findByText(/Version 0\.1\.19\./)).toBeTruthy();
        const button = screen.getByRole("button", { name: /Download/ });
        expect(button.hasAttribute("disabled")).toBe(true);
        expect(button.textContent).toContain("Checking the latest version");
    });

    it("keep the button disabled while loading, then swap in the fresh version and link", async () => {
        window.localStorage.setItem(
            "polaris.downloads.example/fresh:desktop",
            JSON.stringify({ download: release("0.1.18", "Polaris-0.1.18.exe"), reached: true })
        );
        let answer!: (lookup: AppLookup) => void;
        const lookup = new Promise<AppLookup>((resolve) => (answer = resolve));
        render(<LiveFiles app="desktop" repo="example/fresh" lookup={lookup} />, {
            wrapper: MessagesWrapper
        });

        expect(await screen.findByText("0.1.18")).toBeTruthy();
        expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
        const waiting = screen.getAllByRole("button", { name: /Download/ });
        expect(waiting.length).toBeGreaterThan(0);
        expect(waiting.every((button) => button.hasAttribute("disabled"))).toBe(true);

        await act(async () =>
            answer({ download: release("0.1.19", "Polaris-0.1.19.exe"), reached: true })
        );

        expect(screen.getByText("0.1.19")).toBeTruthy();
        expect(screen.queryByText("0.1.18")).toBeNull();
        const links = screen.getAllByRole("link", { name: /Download/ });
        expect(links.some((link) => link.getAttribute("href")?.includes("Polaris-0.1.19.exe"))).toBe(
            true
        );
        expect(screen.queryAllByRole("button", { name: /Download/ })).toEqual([]);
        expect(screen.queryByText("Checking the latest version")).toBeNull();
        // Kept for the next visit.
        expect(window.localStorage.getItem("polaris.downloads.example/fresh:desktop")).toContain(
            "0.1.19"
        );
    });

    it("keep the rows and point at the release page when GitHub cannot be asked", async () => {
        render(
            <LiveFiles
                app="desktop"
                repo="example/down"
                lookup={Promise.resolve({ download: null, reached: false })}
            />,
            { wrapper: MessagesWrapper }
        );

        expect(await screen.findByText(/GitHub did not answer just now/)).toBeTruthy();
        const releasesLinks = screen.getAllByRole("link", { name: /Releases/ });
        expect(releasesLinks.length).toBeGreaterThan(0);
        expect(releasesLinks[0]?.getAttribute("href")).toBe(
            "https://github.com/example/down/releases"
        );
        expect(screen.queryAllByRole("button", { name: /Download/ })).toEqual([]);
        // Not kept: the next visit asks again rather than remembering a failure.
        expect(window.localStorage.getItem("polaris.downloads.example/down:desktop")).toBeNull();
    });

    it("keep showing a held release when GitHub cannot be asked this time", async () => {
        window.localStorage.setItem(
            "polaris.downloads.example/held:desktop",
            JSON.stringify({ download: release("0.1.18", "Polaris-0.1.18.exe"), reached: true })
        );
        render(
            <LiveFiles
                app="desktop"
                repo="example/held"
                lookup={Promise.resolve({ download: null, reached: false })}
            />,
            { wrapper: MessagesWrapper }
        );

        const links = await screen.findAllByRole("link", { name: /Download/ });
        expect(links.some((link) => link.getAttribute("href")?.includes("Polaris-0.1.18.exe"))).toBe(
            true
        );
    });

    it("ignore a held answer that is not a release", async () => {
        window.localStorage.setItem(
            "polaris.downloads.example/junk:desktop",
            JSON.stringify({
                download: { url: "javascript:alert(1)", version: "9.9.9", files: [] },
                reached: true
            })
        );
        render(<LiveFiles app="desktop" repo="example/junk" lookup={hanging()} />, {
            wrapper: MessagesWrapper
        });
        await act(async () => undefined);

        expect(screen.queryByText("9.9.9")).toBeNull();
        expect(screen.queryAllByRole("link")).toEqual([]);
        const buttons = screen.getAllByRole("button", { name: /Download/ });
        expect(buttons.every((button) => button.hasAttribute("disabled"))).toBe(true);
    });
});

describe("the Stream Deck files before GitHub has answered", () => {
    it("draw the button disabled, and enable it with the fresh file", async () => {
        let answer!: (lookup: AppLookup) => void;
        const lookup = new Promise<AppLookup>((resolve) => (answer = resolve));
        render(
            <LiveDeckFile
                app="streamdeck"
                repo="example/deck"
                lookup={lookup}
                suffix=".streamDeckPlugin"
            />,
            { wrapper: MessagesWrapper }
        );

        const waiting = await screen.findByRole("button");
        expect(waiting.hasAttribute("disabled")).toBe(true);
        expect(waiting.textContent).toContain("Checking the latest version");

        await act(async () =>
            answer({ download: release("1.2.0", "polaris.streamDeckPlugin"), reached: true })
        );

        const link = screen.getByRole("link");
        expect(link.getAttribute("href")).toContain("polaris.streamDeckPlugin");
        expect(link.textContent).toContain("1.2.0");
    });
});

describe("the phones card's two picks", () => {
    const ipa = release("0.1.5", "polaris-ios.ipa");
    const listed = {
        ...ipa,
        files: [...ipa.files, ...release("0.1.5", "polaris-ios-source.json").files]
    };
    const card = (download: typeof listed | null, webApp = false) => (
        <MobileMethods
            webApp={webApp}
            serverUrl="https://polaris.example.com/"
            repo={REPO}
            android={<p>android files</p>}
            ios={<IosFilesOffer download={download} sourceUrl="https://polaris.example.com/api/polaris/ios-source" />}
        />
    );
    const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole("radio", { name }));

    /** The app link is only drawn on a screen that can open it. */
    const onIPhone = () =>
        vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"
        );

    it("starts on Android, and shows Obtainium's address when picked", () => {
        render(card(listed), { wrapper: MessagesWrapper });
        expect(screen.getByText("android files")).toBeTruthy();
        pick("Obtainium");
        expect(screen.queryByText("android files")).toBeNull();
        expect(screen.getByText(`https://github.com/${REPO}`)).toBeTruthy();
    });

    it("adds this server's source to the app picked for iPhone", () => {
        onIPhone();
        render(card(listed), { wrapper: MessagesWrapper });
        pick("iOS");
        const source = encodeURIComponent("https://polaris.example.com/api/polaris/ios-source");
        const add = () => screen.getByRole("link", { name: /Add to/ }).getAttribute("href");
        expect(add()).toBe(`sidestore://source?url=${source}`);
        pick(/^AltStore/);
        expect(add()).toBe(`altstore://source?url=${source}`);
        pick(/^Paid account/);
        expect(screen.queryByRole("link", { name: /Add to/ })).toBeNull();
        expect(screen.getByRole("link", { name: /Get the IPA/ }).getAttribute("href")).toContain(
            "polaris-ios.ipa"
        );
    });

    it("orders the iPhone ways by effort and recommends SideStore, source action included", async () => {
        onIPhone();
        render(card(listed, true), { wrapper: MessagesWrapper });
        pick("iOS");
        const group = screen.getByRole("radiogroup", { name: "How to install it" });
        const ways = within(group).getAllByRole("radio");
        const name = (way: Element) =>
            document.getElementById(way.getAttribute("aria-labelledby") ?? "")?.textContent;
        expect(ways.map(name)).toEqual(["Web app", "Paid account", "SideStore", "AltStore"]);
        expect(ways.map((way) => way.textContent?.includes("Recommended"))).toEqual([
            false,
            false,
            true,
            false
        ]);
        expect(screen.getByRole("link", { name: /Add to SideStore/ })).toBeTruthy();
        expect(screen.getByRole("link", { name: "SideStore setup guide" }).getAttribute("href")).toBe(
            "https://docs.sidestore.io/docs/installation/prerequisites"
        );
        pick(/^Web app/);
        // The public address, not the name this browser reached the page by.
        expect(await screen.findByText("https://polaris.example.com")).toBeTruthy();
        expect(screen.queryByRole("link", { name: /IPA|Add to/ })).toBeNull();
    });

    it("offers no web app where the page is not a Polaris", () => {
        render(card(listed), { wrapper: MessagesWrapper });
        pick("iOS");
        expect(screen.queryByRole("radio", { name: /^Web app/ })).toBeNull();
    });

    it("says the iPhone app is not published, with no link, while there is no release", () => {
        render(card(null), { wrapper: MessagesWrapper });
        pick("iOS");
        expect(screen.getByText("The iPhone app is not published yet.")).toBeTruthy();
        expect(screen.queryByRole("link", { name: /IPA|Add to/ })).toBeNull();
    });
});
