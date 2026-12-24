// @vitest-environment jsdom

/**
 * What the camera dialog's Address field actually draws once the owner's
 * camera has moved networks (BUG-0422): the "Found at X by its MAC" note
 * with its one-click "Use this address", the "Find it" list of candidates when no MAC is
 * known yet, and the "moved networks" notice on a camera already relocated.
 *
 * `address-follow.test.ts` pins the pure decisions; this pins that the
 * dialog actually renders them for the owner to click.
 */

import "@/components/app-host/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { AddressHint, FoundDevice } from "@polaris-app/places/src/lib/camera-find";
import { AddressFollowNotice } from "@polaris-app/places/src/screens/cameras/address-follow-notice";

let hint: AddressHint | null = null;
let found: FoundDevice[] = [];

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    cameraAddressHintAction: async () => ({ hint }),
    findCameraAction: async () => ({ found })
}));

async function painted(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

afterEach(() => {
    cleanup();
    hint = null;
    found = [];
});

const camera = {
    id: "cam",
    address: "192.168.50.20",
    addressMovedFrom: null as string | null,
    addressMovedAt: null as string | null
};

describe("a camera whose MAC answers on the new VLAN", () => {
    it("offers the new address in one click", async () => {
        hint = { state: "moved", address: "10.20.0.102", mac: "AA:BB:CC:00:11:22" };
        const onUse = vi.fn();

        render(<AddressFollowNotice camera={camera} typed={camera.address} onUse={onUse} />);
        await painted();

        expect(screen.getByText("Found at 10.20.0.102 by its MAC.")).toBeDefined();
        const button = screen.getByText("Use this address");
        expect(button).toBeDefined();
        button.click();
        expect(onUse).toHaveBeenCalledWith("10.20.0.102");
    });
});

describe("a camera with no MAC on file yet", () => {
    it("lists what 'Find it' turns up on the reached networks", async () => {
        hint = { state: "missing", mac: false };
        found = [
            { address: "10.20.0.102", mac: "AA:BB:CC:00:11:22", vendor: "Tapo", network: "IOT_NET" }
        ];
        const onUse = vi.fn();

        const { container } = render(
            <AddressFollowNotice camera={camera} typed={camera.address} onUse={onUse} />
        );
        await painted();

        await act(async () => {
            screen.getByText("Find it").click();
            await Promise.resolve();
        });

        expect(screen.getByText("10.20.0.102")).toBeDefined();
        expect(screen.getByText(/IOT_NET/)).toBeDefined();
        // Reviewer-visible evidence of the actual markup the browser draws.
        console.log("RENDERED_ADDRESS_FOLLOW_HTML_START");
        console.log(container.innerHTML);
        console.log("RENDERED_ADDRESS_FOLLOW_HTML_END");
    });
});

describe("a camera already relocated", () => {
    it("says it moved, for a week", async () => {
        hint = { state: "ok" };
        const moved = {
            ...camera,
            address: "10.20.0.102",
            addressMovedFrom: "192.168.50.20",
            addressMovedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
        };

        render(<AddressFollowNotice camera={moved} typed={moved.address} onUse={vi.fn()} />);
        await painted();

        expect(
            screen.getByText(/Address updated to 10\.20\.0\.102.*It was 192\.168\.50\.20/)
        ).toBeDefined();
    });
});
