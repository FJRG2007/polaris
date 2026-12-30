// @vitest-environment jsdom

/**
 * "Add to SideStore" is a link only an iPhone with SideStore installed answers.
 * Elsewhere it did nothing: another screen now shows a code for the phone, and
 * a phone where nothing opens says so.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { AppDownload } from "@/lib/app-releases";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IosFilesOffer } from "@polaris/ui/account-downloads/ios-files-offer";
import { MobileMethods } from "@polaris/ui/account-downloads/mobile-methods";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const DOWNLOAD: AppDownload = {
    version: "1.0.0",
    url: "https://example.com/release",
    files: [
        { name: "Polaris.ipa", url: "https://example.com/Polaris.ipa", size: 1 },
        { name: "polaris-ios-source.json", url: "https://example.com/polaris-ios-source.json", size: 1 }
    ]
};
const SOURCE = "https://polaris.example.com/api/polaris/ios-source";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
const MISSING = /SideStore did not open/;

function draw(agent: string) {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(agent);
    return render(<IosFilesOffer download={DOWNLOAD} sourceUrl={SOURCE} />, {
        wrapper: MessagesWrapper
    });
}

function press() {
    const link = screen.getByRole("link", { name: "Add to SideStore" });
    // jsdom cannot follow the scheme; only the press matters here.
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
}

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("adding the iPhone source", () => {
    it("shows a code for the phone, and no app link, on a computer", () => {
        const { container } = draw("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
        expect(screen.getByText("Scan with your iPhone's camera", { selector: "p" })).toBeTruthy();
        expect(container.querySelector("svg title")).toBeTruthy();
        expect(container.querySelector('a[href^="sidestore://"]')).toBeNull();
        expect(screen.getByText(SOURCE)).toBeTruthy();
    });

    it("keeps the app link on an iPhone and says when nothing opened", () => {
        const { container } = draw(PHONE);
        expect(container.querySelector('a[href^="sidestore://source?url="]')).toBeTruthy();
        expect(screen.queryByText("Scan with your iPhone's camera")).toBeNull();
        press();
        wait(1999);
        expect(screen.queryByText(MISSING)).toBeNull();
        wait(1);
        expect(screen.getByText(MISSING)).toBeTruthy();
        expect(screen.getByRole("link", { name: "SideStore install guide" }).getAttribute("href")).toBe(
            "https://docs.sidestore.io/docs/installation/prerequisites"
        );
        expect(screen.getByRole("link", { name: "Get the IPA" })).toBeTruthy();
    });

    it("says nothing when the app takes the screen", () => {
        draw(PHONE);
        press();
        fireEvent.blur(window);
        wait(5000);
        expect(screen.queryByText(MISSING)).toBeNull();
    });

    it("opens the iPhone tab, on the app the code was made for", () => {
        window.history.replaceState(null, "", "?ios=altstore");
        render(<MobileMethods repo="example/app" android={null} ios={<p>ios files</p>} serverUrl={null} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByText("ios files")).toBeTruthy();
        expect(screen.getByRole("radio", { name: /^AltStore/ })).toSatisfy((radio: Element) => radio.getAttribute("aria-checked") === "true");
        window.history.replaceState(null, "", "/");
    });
});
