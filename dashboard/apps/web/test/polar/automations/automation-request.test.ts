/**
 * A request to build an automation is routed to a reasoning model, keeps the
 * house untouched, and draws no list of the devices read on the way.
 */

import { describe, expect, it } from "vitest";
import { drawnLists } from "@/lib/polar/tool-results";
import { autoRoute, turnSignals } from "@/lib/polar/automatic";
import { ACTING_TOOLS, asksForAutomation, SEARCH_TOOLS } from "@/lib/polar/automation-request";

describe("asksForAutomation", () => {
    it("knows a request to build one, in both languages", () => {
        for (const words of [
            "Create an automation in my personal space, as a draft: lights off",
            "Crea una automatización en mi espacio, como borrador: apaga todo",
            "Crea un modo cine que apague todas las luces excepto la del baño",
            "haz una escena de noche",
            "make me a movie night mode"
        ])
            expect(asksForAutomation(words), words).toBe(true);
    });

    it("leaves an order to act now alone", () => {
        for (const words of [
            "turn off the living room lights",
            "apaga las luces del salón",
            "activa el modo cine",
            "which automations are failing?"
        ])
            expect(asksForAutomation(words), words).toBe(false);
    });

    it("routes it to a reasoning model and withholds device control", () => {
        const signals = turnSignals([{ role: "user", parts: [{ type: "text", text: "hi" }] }]);
        expect(autoRoute(signals)).toBe("fast");
        expect(autoRoute({ ...signals, builds: true })).toBe("reasoning");
        expect(ACTING_TOOLS.has("places_devices_switch")).toBe(true);
        expect(ACTING_TOOLS.has("automations_create")).toBe(false);
        // Mail and tasks are not read to build one.
        expect(SEARCH_TOOLS.has("polaris_search")).toBe(true);
    });
});

describe("drawnLists", () => {
    const devices = {
        type: "tool-places_devices",
        output: { data: { devices: [{ name: "Lamp" }, { name: "Plug" }] } }
    };

    it("draws the same list once", () => {
        expect(drawnLists([devices, { ...devices }]).size).toBe(1);
    });

    it("draws none that was read to build or operate something", () => {
        expect(drawnLists([devices, { type: "tool-automations_create" }]).size).toBe(0);
        expect(drawnLists([devices, { type: "tool-places_devices_switch" }]).size).toBe(0);
    });

    it("draws no automations read on the way to changing one", () => {
        const automations = {
            type: "tool-automations_list",
            output: { data: { automations: [{ name: "Modo cine" }, { name: "Dehumidifier" }] } }
        };
        expect(drawnLists([automations]).size).toBe(1);
        expect(drawnLists([automations, { type: "tool-automations_update" }]).size).toBe(0);
        expect(drawnLists([automations, { type: "tool-notes_create" }]).size).toBe(0);
    });
});
