// @vitest-environment jsdom

/**
 * A camera at a place the viewer's access limit keeps out of live view says so
 * on its tile, instead of trying a stream the server refuses and reading as a
 * camera that is down.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CameraView } from "../../../places/src/lib/cameras";
// The dashboard's pieces the screen takes, as the layout provides them.
import "@/components/app-host/client";

const scope = vi.hoisted(() => ({ value: null as Map<string, Set<string>> | null }));

vi.mock("@polaris/app-host", async (original) => {
    const real = (await original()) as { host: Record<string, unknown> };
    return {
        ...real,
        host: new Proxy(real.host, {
            get: (target, key) =>
                key === "resourceScopes" ? { scopeFor: async () => scope.value } : Reflect.get(target, key)
        })
    };
});

const { markLiveRefused } = await import("../../../places/src/lib/limit");
const { CameraTile } = await import("../../../places/src/screens/camera-tile");

function camera(overrides: Partial<CameraView> = {}): CameraView {
    return {
        id: "cam",
        name: "Front door",
        placeId: "home",
        zone: "Porch",
        enabled: true,
        privacy: false,
        power: "mains",
        offlineSince: null,
        ...overrides
    } as CameraView;
}

beforeAll(() => {
    globalThis.IntersectionObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
            return [];
        }
    } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
    cleanup();
    scope.value = null;
});

describe("markLiveRefused", () => {
    it("leaves every camera alone for an account with no limit", async () => {
        const list = [camera({ id: "a" }), camera({ id: "b", placeId: "cabin" })];
        expect(await markLiveRefused("user", list)).toEqual(list);
    });

    it("marks only the cameras whose place the limit keeps out of live view", async () => {
        scope.value = new Map([
            ["home", new Set(["view", "live"])],
            ["cabin", new Set(["view"])]
        ]);
        const marked = await markLiveRefused("user", [
            camera({ id: "a" }),
            camera({ id: "b", placeId: "cabin" }),
            camera({ id: "c", placeId: "elsewhere" })
        ]);
        expect(marked.map((one) => [one.id, one.liveRefused ?? false])).toEqual([
            ["a", false],
            ["b", true],
            ["c", true]
        ]);
    });
});

describe("a tile kept out of live view", () => {
    it("says the access limit is why, not that the camera is down", async () => {
        render(
            <CameraTile camera={camera({ liveRefused: true })} live canControl={false} idle={false} onOpen={() => undefined} />
        );
        await act(async () => undefined);
        expect(screen.getByText("Your access does not include live view")).toBeDefined();
        expect(screen.queryByText("Not answering")).toBeNull();
        expect(document.querySelector("img, video")).toBeNull();
    });
});
