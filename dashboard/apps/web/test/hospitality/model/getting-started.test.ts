/**
 * The Getting started checklist: which steps it lists, in which order, and where each one opens.
 */

import { describe, expect, it } from "vitest";
import { SETUP_STEPS, setupComplete, setupDismissKey, setupItems } from "@polaris-app/hospitality/src/model/getting-started";

const none = { products: false, printer: false, staff: false, device: false, taxes: false, tables: false };
const all = { products: true, printer: true, staff: true, device: true, taxes: true, tables: true };

describe("setupItems", () => {
    it("lists every step in setup order", () => {
        expect(setupItems(none).map((item) => item.step)).toEqual([...SETUP_STEPS]);
        expect(SETUP_STEPS).toEqual(["products", "taxes", "tables", "printer", "staff", "device"]);
    });

    it("marks each step from its own fact", () => {
        for (const step of SETUP_STEPS) {
            const items = setupItems({ ...none, [step]: true });
            expect(items.filter((item) => item.done).map((item) => item.step)).toEqual([step]);
        }
    });

    it("opens the page that fixes each step", () => {
        const targets = Object.fromEntries(setupItems(none).map((item) => [item.step, item.target]));
        expect(targets).toEqual({
            products: { href: "/hospitality/menu" },
            taxes: { href: "/hospitality/settings/taxes" },
            tables: { editFloor: true },
            printer: { href: "/hospitality/settings/printers" },
            staff: { href: "/hospitality/settings/staff" },
            device: { href: "/hospitality/devices" }
        });
    });
});

describe("setupComplete", () => {
    it("is complete only when every step is done", () => {
        expect(setupComplete(setupItems(all))).toBe(true);
        expect(setupComplete(setupItems(none))).toBe(false);
        expect(setupComplete(setupItems({ ...all, device: false }))).toBe(false);
    });
});

describe("setupDismissKey", () => {
    it("is scoped to the venue", () => {
        expect(setupDismissKey("v1")).toBe("polaris.hospitality.gettingStarted.hidden.v1");
        expect(setupDismissKey("v1")).not.toBe(setupDismissKey("v2"));
    });
});
