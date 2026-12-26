// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { DeckActionView } from "@/lib/deck/types";
import { dialChoices } from "@/app/(app)/account/plugins/dial-picker";
import { readDialTarget } from "@polaris/core/device-plugins";

const dial: DeckActionView = {
    id: "places.climate",
    kind: "dial",
    area: "places",
    label: "Air conditioner",
    icon: "thermometer",
    live: true,
    options: [{ name: "deviceId", type: "choice", label: "Device", required: true, choices: [{ value: "a1", label: "Bedroom" }] }]
};

describe("what a knob on a Polaris device can be set to", () => {
    it("lists each device under its dial, saved in the form the desktop reads", () => {
        const [choice] = dialChoices([dial]);
        expect(choice).toMatchObject({ label: "Bedroom", hint: "Air conditioner" });
        expect(readDialTarget(choice!.value)).toEqual({ action: "places.climate", options: { deviceId: "a1" } });
    });
});
