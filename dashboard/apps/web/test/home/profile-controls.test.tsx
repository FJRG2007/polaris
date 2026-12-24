// @vitest-environment jsdom

/**
 * A typed property (profile-controls.tsx's `TypedValue`) shows what the
 * appliance last reported. Its input takes a background refresh while
 * nobody has touched it, but never overwrites a value somebody is mid-typing
 * - the bug a stale `useState` initializer let through before it tracked
 * what it last showed.
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileControls } from "@polaris-app/places/src/screens/devices/profile-controls";
import type { DeviceView, ProfileProperty } from "@polaris-app/places/src/lib/device-kinds";

function numberProperty(value: number | null): ProfileProperty {
    return {
        id: "resource.target",
        sub: null,
        resource: "resource",
        key: "target",
        location: null,
        located: false,
        type: "number",
        readable: true,
        writable: true,
        choices: [],
        range: null,
        unit: null,
        value
    };
}

function device(property: ProfileProperty): DeviceView {
    return {
        id: "device-1",
        vendor: "lg",
        kind: "machine",
        name: "Fixture dryer",
        zone: "",
        placeId: "place-1",
        model: "",
        firmware: "",
        state: "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        controllable: true,
        reading: null,
        stateAt: null,
        profile: { type: "DRYER", power: null, headline: null, properties: [property] }
    };
}

function drawn(value: number | null) {
    return withMessages(
        <ProfileControls
            device={device(numberProperty(value))}
            canControl
            busy={null}
            onAct={vi.fn()}
            detailed
        />
    );
}

afterEach(cleanup);

describe("a typed property's input", () => {
    it("takes a background refresh while nobody has touched it", () => {
        const { rerender } = render(drawn(18));
        const input = screen.getByRole("spinbutton") as HTMLInputElement;
        expect(input.value).toBe("18");
        rerender(drawn(21));
        expect(input.value).toBe("21");
    });

    it("never overwrites a value somebody is mid-typing", () => {
        const { rerender } = render(drawn(18));
        const input = screen.getByRole("spinbutton") as HTMLInputElement;
        fireEvent.change(input, { target: { value: "25" } });
        expect(input.value).toBe("25");
        // The appliance reported something else in the background, mid-edit.
        rerender(drawn(21));
        expect(input.value).toBe("25");
        // Once sent and the appliance confirms, it takes over again.
        rerender(drawn(25));
        rerender(drawn(30));
        expect(input.value).toBe("30");
    });
});
