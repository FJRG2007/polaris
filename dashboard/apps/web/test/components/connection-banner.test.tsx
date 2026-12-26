// @vitest-environment jsdom

/**
 * The connection banner: said the moment the device goes offline, "back online"
 * only after a real drop and only for a moment, and a slow line named only in a
 * call. And, told apart from all of that, Polaris itself not answering while the
 * device is online - an update rolling over says so as an update - and Polaris
 * coming back, unless it came back on a new build, which the new-build card says.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesWrapper, withMessages } from "../setup/i18n";

let state = { online: true, recovered: false, slow: false };
vi.mock("@enigmax/primitives/react/network", () => ({ useNetworkState: () => state }));
let newBuild = false;
vi.mock("@/lib/new-build", () => ({ checkForNewBuild: async () => newBuild }));
// The server's own internet line is asked on its own schedule
// (test/lib/host-internet.test.ts); here it is only a value the banner reads.
let hostIsOffline = false;
vi.mock("@/lib/host-internet", () => ({
    hostOffline: () => hostIsOffline,
    subscribeHostOffline: () => () => {}
}));

// Remembering and finding the address has its own test (test/lib/local-address.test.ts).
let offer: { origin: string; proven: boolean } | null = null;
let lanName = false;
let domainAnswers = false;
const moveTo = vi.fn(async () => undefined);
const findLocalAddress = vi.fn(async () => offer);
vi.mock("@/lib/local-address", async (original) => ({
    ...(await original<typeof import("@/lib/local-address")>()),
    rememberInstance: async () => undefined,
    refreshHandoff: async () => undefined,
    findLocalAddress,
    hasLanName: () => lanName,
    answersAsThisPolaris: async () => domainAnswers,
    moveTo
}));
// The rules themselves have their own test (test/lib/address-failover.test.ts).
let access = "unknown";
vi.mock("@/lib/address-failover", async (original) => ({
    ...(await original<typeof import("@/lib/address-failover")>()),
    localNetworkAccess: async () => access
}));
let safe = true;
vi.mock("@/lib/reload-safety", () => ({ safeToReload: () => safe }));

const { BANNER_HEIGHT_VAR, ConnectionBanner, SlowConnectionNotice } =
    await import("@/components/connection-banner");
const { noteResponseStatus, noteStreamTrouble, probeNow, resetReachability } = await import(
    "@/lib/reachability"
);
const { clearUpdateInProgress, markUpdateInProgress } = await import("@/lib/update-in-progress");
const { moveFragment } = await import("@/lib/local-address");

/** Whether the probe finds Polaris answering. */
let answering = true;
const fetchMock = vi.fn(async () =>
    answering
        ? new Response(JSON.stringify({ build: "b1" }), {
              headers: { "content-type": "application/json" }
          })
        : Promise.reject(new TypeError("Failed to fetch"))
);

beforeEach(() => {
    offer = null;
    lanName = false;
    domainAnswers = false;
    access = "unknown";
    safe = true;
    moveTo.mockClear();
    findLocalAddress.mockClear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/tasks?view=board");
    state = { online: true, recovered: false, slow: false };
    newBuild = false;
    hostIsOffline = false;
    answering = true;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    // jsdom here has no storage of its own; the mark lives in it.
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key)
    });
    resetReachability();
    clearUpdateInProgress();
    vi.useFakeTimers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

/** Something the app was doing failed, and the probe it starts has answered -
 *  twice when Polaris is silent, since one unanswered probe is not said. */
async function streamDrops(): Promise<void> {
    await act(async () => {
        noteStreamTrouble();
        if (!(await probeNow())) await vi.advanceTimersByTimeAsync(2000);
    });
}

describe("the connection banner", () => {
    it("says nothing on a page that opened online", () => {
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(container.textContent).toBe("");
    });

    it("sits in the page instead of over it, and gives its height back when it goes", () => {
        state = { online: false, recovered: false, slow: false };
        const { unmount } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        // Floating, it covered the search box and the header's text.
        expect(screen.getByRole("status").className).not.toContain("fixed");
        expect(document.documentElement.style.getPropertyValue(BANNER_HEIGHT_VAR)).not.toBe("");
        unmount();
        expect(document.documentElement.style.getPropertyValue(BANNER_HEIGHT_VAR)).toBe("");
    });

    it("says so the moment the device is offline", () => {
        state = { online: false, recovered: false, slow: false };
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain("You're offline");
    });

    it("says back online after a drop, then goes away by itself", () => {
        state = { online: true, recovered: true, slow: false };
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(screen.getByText("Back online")).toBeTruthy();
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(container.textContent).toBe("");
    });

    it("reads in Spanish", () => {
        state = { online: false, recovered: false, slow: false };
        render(withMessages(<ConnectionBanner />, "es-ES"));
        expect(screen.getByRole("status").textContent).toContain("Sin conexión");
    });
});

describe("when Polaris itself does not answer", () => {
    it("asks nothing while everything works", () => {
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        act(() => {
            vi.advanceTimersByTime(10 * 60 * 1000);
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("says quietly when the server has no internet, and gives way to being offline", () => {
        hostIsOffline = true;
        const { rerender } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain("No internet connection");
        state = { online: false, recovered: false, slow: false };
        rerender(<ConnectionBanner />);
        expect(screen.getByRole("status").textContent).toContain("You're offline");
    });

    it("says Polaris cannot be reached, apart from being offline", async () => {
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        const status = screen.getByRole("status").textContent ?? "";
        expect(status).toContain("Can't reach Polaris");
        expect(status).not.toContain("offline");
        expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
    });

    it("offers this Polaris on another address once it stops answering", async () => {
        offer = { origin: "https://polaris.local", proven: true };
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        const link = screen.getByRole("link", { name: "Switch now" });
        expect(link.getAttribute("href")).toContain("https://polaris.local/");
        offer = null;
    });

    it("sends an unproven address nothing of the current one", async () => {
        offer = { origin: "https://polaris.local", proven: false };
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        const link = screen.getByRole("link", { name: "Open on your network" });
        expect(link.getAttribute("href")).toBe("https://polaris.local");
        offer = null;
    });

    it("switches to a proven public address too", async () => {
        offer = { origin: "https://other.example.com", proven: true };
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        const link = screen.getByRole("link", { name: "Switch now" });
        expect(link.getAttribute("href")).toContain("https://other.example.com/");
        offer = null;
    });

    it("says only that the device is offline when it is, without asking Polaris", async () => {
        answering = false;
        state = { online: false, recovered: false, slow: false };
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        expect(screen.getByRole("status").textContent).toContain("You're offline");
    });

    it("says an update is rolling over rather than that something broke", async () => {
        answering = false;
        markUpdateInProgress();
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        expect(screen.getByRole("status").textContent).toContain("Polaris is updating");
    });

    it("says Polaris is back once it answers again, then goes away by itself", async () => {
        answering = false;
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        answering = true;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(screen.getByRole("status").textContent).toContain("Polaris is back");
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(container.textContent).toBe("");
    });

    it("leaves a return on a new build to the new-build card", async () => {
        answering = false;
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        answering = true;
        newBuild = true;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(container.textContent).toBe("");
    });

    it("reads in Spanish", async () => {
        answering = false;
        const { unmount } = render(withMessages(<ConnectionBanner />, "es-ES"));
        await streamDrops();
        expect(screen.getByRole("status").textContent).toContain(
            "No se puede contactar con Polaris"
        );
        expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
        unmount();
        markUpdateInProgress();
        render(withMessages(<ConnectionBanner />, "es-ES"));
        expect(screen.getByRole("status").textContent).toContain("Polaris se está actualizando");
        answering = true;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(screen.getByRole("status").textContent).toContain("Polaris ha vuelto");
    });
});

describe("not on a blip (2026-12-25)", () => {
    it("says nothing for one unanswered probe, as a phone waking its radio makes", async () => {
        answering = false;
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await act(async () => {
            noteStreamTrouble();
            await probeNow();
        });
        expect(container.textContent).toBe("");
        answering = true;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
        });
        expect(container.textContent).not.toContain("Can't reach");
    });

    it("goes the moment the app gets an answer again, not after the backoff", async () => {
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        // The backoff has grown to minutes' worth of waits.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000 + 8000 + 1000);
        });
        expect(screen.getByRole("status").textContent).toContain("Can't reach Polaris");
        answering = true;
        await act(async () => {
            noteResponseStatus(200);
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByRole("status").textContent).toContain("Polaris is back");
    });
});

describe("moving to the local network by itself", () => {
    const LAN = "https://lan-192-168-1-2.example.com";

    /** The domain stays silent through the first probes after a drop. */
    async function silentFor(ms: number): Promise<void> {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });
    }

    it("says why a local-certificate address is not switched to by itself", async () => {
        offer = { origin: "https://polaris.local", proven: false };
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await silentFor(30_000);
        expect(moveTo).not.toHaveBeenCalled();
        expect(screen.getByRole("status").textContent).toContain("does not switch to it by itself");
    });

    it("moves to the proven address once the domain stays silent - not on a blip", async () => {
        offer = { origin: LAN, proven: true };
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        expect(moveTo).not.toHaveBeenCalled();
        expect(screen.getByRole("status").textContent).toContain("Switching to your local network");
        await silentFor(2000);
        expect(moveTo).not.toHaveBeenCalled();
        await silentFor(4000);
        expect(moveTo).toHaveBeenCalledWith(offer);
    });

    it("waits for unsaved work, says so, and goes once it is saved", async () => {
        offer = { origin: LAN, proven: true };
        answering = false;
        safe = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await silentFor(6000);
        expect(moveTo).not.toHaveBeenCalled();
        expect(screen.getByRole("status").textContent).toContain("once your changes are saved");
        // The reader can still go now, by hand.
        expect(screen.getByRole("link", { name: "Switch now" })).toBeTruthy();
        safe = true;
        await silentFor(2000);
        expect(moveTo).toHaveBeenCalledWith(offer);
    });

    it("does not move when the local address does not answer either: the whole server is down", async () => {
        offer = null;
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await silentFor(30_000);
        expect(moveTo).not.toHaveBeenCalled();
        expect(screen.getByRole("status").textContent).toContain("Can't reach Polaris");
    });

    it("says updating, learned from the server, and does not flee an update", async () => {
        offer = { origin: LAN, proven: true };
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        // Polaris said an update was under way while it still answered.
        fetchMock.mockImplementationOnce(
            async () =>
                new Response(JSON.stringify({ build: "b1", updating: true }), {
                    headers: { "content-type": "application/json" }
                })
        );
        await act(async () => {
            await probeNow();
        });
        answering = false;
        await streamDrops();
        await silentFor(10_000);
        expect(screen.getByRole("status").textContent).toContain("Polaris is updating");
        expect(moveTo).not.toHaveBeenCalled();
    });

    it("asks the browser for the local network from a click, never on its own", async () => {
        offer = { origin: "https://polaris.local", proven: false };
        lanName = true;
        access = "prompt";
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        expect(findLocalAddress).toHaveBeenLastCalledWith({ ask: false });
        await act(async () => {
            screen.getByRole("button", { name: "Switch automatically" }).click();
        });
        expect(findLocalAddress).toHaveBeenLastCalledWith({ timeoutMs: 60_000 });
    });

    it("says what to allow when the browser blocks the local network", async () => {
        offer = { origin: "https://polaris.local", proven: false };
        lanName = true;
        access = "denied";
        answering = false;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await streamDrops();
        await act(async () => {});
        expect(screen.getByRole("status").textContent).toContain("Allow local network access");
        expect(screen.getByRole("link", { name: "Open on your network" })).toBeTruthy();
    });
});

describe("on the local network, and back", () => {
    const DOMAIN = "https://polaris.example.com";

    function arriveFrom(origin: string): void {
        window.history.replaceState(null, "", `/tasks?view=board${moveFragment(origin, "")}`);
    }

    async function checks(count: number): Promise<void> {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(10_000 * count);
        });
    }

    it("says where the reader is, and goes back once the domain answered a few times in a row", async () => {
        arriveFrom(DOMAIN);
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain(
            "Connected through your local network while polaris.example.com is unreachable."
        );
        await checks(3);
        expect(moveTo).not.toHaveBeenCalled();
        domainAnswers = true;
        await checks(2);
        expect(moveTo).not.toHaveBeenCalled();
        await checks(1);
        expect(moveTo).toHaveBeenCalledWith({ origin: DOMAIN, proven: true });
    });

    it("starts counting again when the domain drops in between", async () => {
        arriveFrom(DOMAIN);
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        domainAnswers = true;
        await checks(2);
        domainAnswers = false;
        await checks(1);
        domainAnswers = true;
        await checks(2);
        expect(moveTo).not.toHaveBeenCalled();
    });

    it("waits for unsaved work before going back, with a way to go now", async () => {
        arriveFrom(DOMAIN);
        safe = false;
        domainAnswers = true;
        render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await checks(3);
        expect(moveTo).not.toHaveBeenCalled();
        expect(screen.getByRole("status").textContent).toContain(
            "polaris.example.com is back. Returning once your changes are saved."
        );
        await act(async () => {
            screen.getByRole("button", { name: "Go back now" }).click();
        });
        expect(moveTo).toHaveBeenCalledWith({ origin: DOMAIN, proven: true });
    });

    it("stays when the reader says so", async () => {
        arriveFrom(DOMAIN);
        domainAnswers = true;
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        await act(async () => {
            screen.getByRole("button", { name: "Stay here" }).click();
        });
        expect(container.textContent).toBe("");
        await checks(5);
        expect(moveTo).not.toHaveBeenCalled();
    });

    it("says it is back on the domain after a move from the local address, then goes away", async () => {
        arriveFrom("https://lan-192-168-1-2.example.com");
        const { container } = render(<ConnectionBanner />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain(`Back on ${window.location.host}`);
        await checks(1);
        expect(container.textContent).toBe("");
        expect(moveTo).not.toHaveBeenCalled();
    });

    it("reads in Spanish", () => {
        arriveFrom(DOMAIN);
        render(withMessages(<ConnectionBanner />, "es-ES"));
        expect(screen.getByRole("status").textContent).toContain(
            "Conectado por tu red local mientras polaris.example.com no responde."
        );
        expect(screen.getByRole("button", { name: "Seguir aquí" })).toBeTruthy();
    });
});
describe("a slow line in a call", () => {
    it("is named when the connection is slow", () => {
        state = { online: true, recovered: false, slow: true };
        render(<SlowConnectionNotice />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain("Your connection is slow");
    });

    it("is not named when it is fine, or when there is none at all", () => {
        const { container, rerender } = render(<SlowConnectionNotice />, {
            wrapper: MessagesWrapper
        });
        expect(container.textContent).toBe("");
        state = { online: false, recovered: false, slow: true };
        rerender(<SlowConnectionNotice />);
        expect(container.textContent).toBe("");
    });
});
