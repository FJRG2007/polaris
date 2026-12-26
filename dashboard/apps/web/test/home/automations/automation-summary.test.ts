/** The plain sentence that opens a Places step's settings. */

import { describe, expect, it } from "vitest";
import { placesCatalogs } from "../../../../places/messages";
import type * as auto from "../../../../places/src/lib/automation-kinds";
import * as words from "../../../../places/src/lib/automation-words";
import { triggerSummary } from "../../../../places/src/lib/automation-summary";

const DEVICES = [{ id: "dry", name: "Dehumidifier", kind: "air" }];
const en = placesCatalogs.translator("en-US", "places");
const say = (trigger: Record<string, unknown>) =>
    triggerSummary(
        { id: "trig01", deviceId: "dry", ...trigger } as unknown as auto.Trigger,
        words.lookupOf(DEVICES),
        DEVICES,
        en
    );

describe("the sentence over a step", () => {
    it("says a full tank", () => {
        expect(say({ kind: "change", attribute: "tankFull", from: "", to: "yes" })).toBe(
            "When the Dehumidifier's water tank becomes full"
        );
    });

    it("says a figure with its unit and how long", () => {
        expect(
            say({ kind: "threshold", measure: "filter", direction: "above", value: 80, forMinutes: 5 })
        ).toBe("When the Dehumidifier's filter life left goes above 80 % for 5 minutes");
    });

    it("asks for the device a step still lacks", () => {
        expect(say({ kind: "change", deviceId: "", attribute: "state", from: "", to: "on" })).toBe(
            "Choose a device to finish this step."
        );
    });
});
