/**
 * The save-time warning the central editor shows for a Places automation:
 * read beside its live siblings, a ring that would keep setting them off is
 * named in the viewer's own words - never a reason to refuse the save.
 */

import * as core from "@polaris/core";
import { describe, expect, it, vi } from "vitest";
import * as nodes from "@polaris-app/places/src/lib/automation-nodes";

const PLACE = "44444444-4444-4444-8444-444444444444";

vi.mock("@polaris/app-host", () => ({
    host: {
        i18nLocaleService: {
            getUserLocale: vi.fn(async (id: string) => (id === "es-user" ? "es-ES" : "en-US"))
        }
    }
}));

const { loopWarnings } = await import("@polaris-app/places/src/lib/automation-loop-check");

function graphOf(listen: string, flip: string) {
    const graph = core.emptyGraph("UTC");
    graph.nodes = [
        {
            id: "trig1",
            type: nodes.triggerNodeType("change"),
            typeVersion: 1,
            config: {
                kind: "change",
                deviceId: listen,
                attribute: "state",
                from: "",
                to: "",
                placeId: PLACE
            }
        },
        {
            id: "step1",
            type: nodes.stepNodeType("device"),
            typeVersion: 1,
            config: { kind: "device", deviceId: flip, do: "toggle", placeId: PLACE }
        }
    ];
    graph.edges = [{ from: { node: "trig1", port: "next" }, to: { node: "step1" } }];
    return graph;
}

describe("the editor's loop warning", () => {
    it("names the other automation that would keep this one running, in English", async () => {
        const found = await loopWarnings({
            actorId: "en-user",
            automationId: "porch",
            name: "Porch light",
            graph: graphOf("porch-light", "hall-light"),
            others: [
                { id: "hall", name: "Hall light", graph: graphOf("hall-light", "porch-light") }
            ]
        });
        expect(found).toEqual([
            {
                text: 'This automation and "Hall light" could keep setting each other off in a loop. Add a condition to one of them.'
            }
        ]);
    });

    it("says the same thing in Spanish for a Spanish-speaking viewer", async () => {
        const found = await loopWarnings({
            actorId: "es-user",
            automationId: "porch",
            name: "Porch light",
            graph: graphOf("porch-light", "hall-light"),
            others: [
                { id: "hall", name: "Hall light", graph: graphOf("hall-light", "porch-light") }
            ]
        });
        expect(found).toEqual([
            {
                text: 'Esta automatización y "Hall light" podrían activarse sin fin unas a otras en bucle. Añade una condición a una de ellas.'
            }
        ]);
    });

    it("says nothing when no sibling automation would set this one off", async () => {
        const found = await loopWarnings({
            actorId: "en-user",
            automationId: "porch",
            name: "Porch light",
            graph: graphOf("porch-light", "hall-light"),
            others: [{ id: "unrelated", name: "Unrelated", graph: graphOf("kitchen", "garage") }]
        });
        expect(found).toEqual([]);
    });
});
