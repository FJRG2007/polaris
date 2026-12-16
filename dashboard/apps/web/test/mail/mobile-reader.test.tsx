// @vitest-environment jsdom

/**
 * Reading a message on a phone: the frame is fitted to the screen, the desktop
 * frame is untouched, and the sandbox and content policy are as strict as ever.
 */

import { MessagesWrapper } from "../setup/i18n";
import { MessageBody } from "@/app/(app)/mail/message-body";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frameDocument } from "@/app/(app)/mail/frame-document";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const ORIGIN = "http://localhost";

describe("the frame document", () => {
    it("is the desktop frame when no phone view is asked for", () => {
        const doc = frameDocument("<p>Hi</p>", false, "reader", ORIGIN);
        expect(doc).toContain("var NARROW = false;");
        expect(doc).not.toContain("font-size:15px");
        expect(doc).toContain("img,video,table{max-width:100%;height:auto;}");
    });

    it("sizes text up and lets a fixed-width layout be measured on a phone", () => {
        const doc = frameDocument("<p>Hi</p>", false, "reader", ORIGIN, {
            narrow: true,
            fit: true
        });
        expect(doc).toContain("var NARROW = true;");
        expect(doc).toContain("var FIT = true;");
        expect(doc).toContain("body{font-size:15px");
        expect(doc).toContain("table{max-width:none;}");
        expect(doc).toContain("pre{white-space:pre-wrap;}");
    });

    it("keeps the content policy exactly as strict on a phone", () => {
        const phone = frameDocument("<p>Hi</p>", false, "own", ORIGIN, {
            narrow: true,
            fit: false
        });
        const desktop = frameDocument("<p>Hi</p>", false, "own", ORIGIN);
        const policy = (doc: string) => /Content-Security-Policy" content="([^"]*)"/.exec(doc)?.[1];
        expect(policy(phone)).toBe(policy(desktop));
        expect(policy(phone)).toContain("default-src 'none'");
        expect(policy(phone)).toContain("img-src data:;");
    });
});

function phone(matches: boolean) {
    vi.stubGlobal(
        "matchMedia",
        (query: string) =>
            ({
                matches,
                media: query,
                addEventListener: () => {},
                removeEventListener: () => {}
            }) as unknown as MediaQueryList
    );
}

describe("the message body on a phone", () => {
    const FIXED = '<table width="600"><tr><td>Weekly news</td></tr></table>';

    async function opened(html: string) {
        const view = render(
            <MessageBody html={html} text="" remoteAllowed={false} trackerVendors={[]} />,
            { wrapper: MessagesWrapper }
        );
        const frame = await waitFor(() => {
            const found = view.container.querySelector("iframe");
            expect(found).toBeTruthy();
            return found as HTMLIFrameElement;
        });
        return { view, frame };
    }

    function frameSays(frame: HTMLIFrameElement, data: object) {
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", { data, source: frame.contentWindow })
            );
        });
    }

    it("offers real size for a message wider than the screen, and fit to come back", async () => {
        phone(true);
        const { view, frame } = await opened(FIXED);
        expect(screen.queryByRole("button", { name: "Show at actual size" })).toBeNull();

        frameSays(frame, { polarisMailHeight: 300, polarisMailScale: 0.6, polarisMailWidth: 600 });
        fireEvent.click(await screen.findByRole("button", { name: "Show at actual size" }));
        await waitFor(() =>
            expect(view.container.querySelector("iframe")?.parentElement?.className).toContain(
                "overflow-x-auto"
            )
        );
        expect(screen.getByRole("button", { name: "Fit to screen" })).toBeTruthy();
    });

    it("stays at actual size once the frame is drawn as wide as the message", async () => {
        phone(true);
        const { view, frame } = await opened(FIXED);
        frameSays(frame, { polarisMailHeight: 300, polarisMailScale: 0.6, polarisMailWidth: 632 });
        fireEvent.click(await screen.findByRole("button", { name: "Show at actual size" }));
        const drawn = () => view.container.querySelector("iframe") as HTMLIFrameElement;
        await waitFor(() => expect(drawn().style.width).toBe("632px"));
        frameSays(drawn(), { polarisMailHeight: 300, polarisMailScale: 1, polarisMailWidth: 0 });
        expect(drawn().style.width).toBe("632px");
        expect(screen.getByRole("button", { name: "Fit to screen" })).toBeTruthy();
    });

    it("sizes the actual-size frame to the message plus the page around it", () => {
        const doc = frameDocument("<p>Hi</p>", false, "own", ORIGIN, { narrow: true, fit: false });
        expect(doc).toContain("document.documentElement.clientWidth - room");
    });

    it("never offers it for a message that fits", async () => {
        phone(true);
        const { frame } = await opened("<p>Short and plain</p>");
        frameSays(frame, { polarisMailHeight: 80, polarisMailScale: 1, polarisMailWidth: 0 });
        expect(screen.queryByRole("button", { name: "Show at actual size" })).toBeNull();
    });

    it("keeps the sandbox exactly as it was", async () => {
        phone(true);
        const { frame } = await opened(FIXED);
        expect(frame.getAttribute("sandbox")).toBe(
            "allow-scripts allow-popups allow-popups-to-escape-sandbox"
        );
    });

    it("draws no phone control on a wide screen", async () => {
        phone(false);
        const { frame } = await opened(FIXED);
        frameSays(frame, { polarisMailHeight: 300, polarisMailScale: 0.6, polarisMailWidth: 600 });
        expect(screen.queryByRole("button", { name: "Show at actual size" })).toBeNull();
    });
});
