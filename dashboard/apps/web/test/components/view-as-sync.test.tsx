// @vitest-environment jsdom

/**
 * Every tab of a browser follows the identity the session is acting as.
 *
 * Reported 2026-12-24: an administrator viewing Polaris as somebody else went
 * back to their own account in one tab, and another tab kept saying "Using
 * Polaris as" that person - while everything it sent was already answered as
 * the administrator. The tabs share the session; only the one that changed it
 * drew again.
 *
 * What a tab hears from another is only a hint: it reloads when the server says
 * the session is not the identity it was drawn for, and never on the message
 * alone, so two tabs cannot keep reloading each other.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const currentViewKeyAction = vi.fn<() => Promise<string | null>>();
vi.mock("@/app/(app)/view-as-actions", () => ({ currentViewKeyAction: () => currentViewKeyAction() }));

const { ViewAsSync } = await import("../../src/components/view-as-sync");
const { viewKeyOf } = await import("../../src/lib/view-key");

/** A BroadcastChannel stand-in that delivers between instances, as the browser does between tabs. */
class FakeChannel {
    static open: FakeChannel[] = [];
    onmessage: ((event: MessageEvent) => void) | null = null;
    sent: unknown[] = [];
    constructor(readonly name: string) {
        FakeChannel.open.push(this);
    }
    postMessage(data: unknown) {
        this.sent.push(data);
    }
    close() {
        FakeChannel.open = FakeChannel.open.filter((one) => one !== this);
    }
    /** Another tab announcing on the same channel. */
    static hear(data: unknown) {
        for (const one of FakeChannel.open) one.onmessage?.({ data } as MessageEvent);
    }
}

let root: Root;
let host: HTMLDivElement;
const reload = vi.fn();

beforeEach(() => {
    FakeChannel.open = [];
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    Object.defineProperty(window, "location", { value: { reload }, configurable: true });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    reload.mockReset();
    currentViewKeyAction.mockReset();
    vi.unstubAllGlobals();
});

const own = viewKeyOf({ id: "admin" });
const viewing = viewKeyOf({ id: "miguel", viewingAs: { mode: "user", startedAt: "2026-12-24T00:00:00.000Z" } });

async function settle() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe("viewKeyOf", () => {
    it("tells a view apart from the account itself, and one view from the next", () => {
        expect(own).not.toBe(viewing);
        expect(viewKeyOf({ id: "miguel", viewingAs: { mode: "user", startedAt: "2026-12-24T01:00:00.000Z" } })).not.toBe(
            viewing
        );
        expect(viewKeyOf({ id: "admin", viewingAs: { mode: "role", startedAt: "2026-12-24T00:00:00.000Z" } })).not.toBe(
            own
        );
    });
});

describe("ViewAsSync", () => {
    it("announces the identity this tab was drawn for", () => {
        act(() => root.render(<ViewAsSync viewKey={viewing} />));
        expect(FakeChannel.open[0]?.name).toBe("polaris.view-as");
        expect(FakeChannel.open[0]?.sent).toEqual([{ key: viewing }]);
    });

    it("reloads a tab still showing the view after another tab left it", async () => {
        currentViewKeyAction.mockResolvedValue(own);
        act(() => root.render(<ViewAsSync viewKey={viewing} />));
        FakeChannel.hear({ key: own });
        await settle();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it("stays put when the server says this tab is already right", async () => {
        // The tab that just changed identity hears an older tab announce the old one.
        currentViewKeyAction.mockResolvedValue(own);
        act(() => root.render(<ViewAsSync viewKey={own} />));
        FakeChannel.hear({ key: viewing });
        await settle();
        expect(currentViewKeyAction).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
    });

    it("does not reload when the session cannot be read", async () => {
        currentViewKeyAction.mockResolvedValue(null);
        act(() => root.render(<ViewAsSync viewKey={viewing} />));
        FakeChannel.hear({ key: own });
        await settle();
        expect(reload).not.toHaveBeenCalled();
    });

    it("ignores the same identity and anything that is not an announcement", async () => {
        act(() => root.render(<ViewAsSync viewKey={viewing} />));
        FakeChannel.hear({ key: viewing });
        FakeChannel.hear("nonsense");
        FakeChannel.hear({ key: "" });
        await settle();
        expect(currentViewKeyAction).not.toHaveBeenCalled();
    });

    it("checks again when the tab comes back into view", async () => {
        currentViewKeyAction.mockResolvedValue(own);
        act(() => root.render(<ViewAsSync viewKey={viewing} />));
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await settle();
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
