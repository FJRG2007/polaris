/**
 * The delivery board's cancel honours the venue's void-PIN setting exactly as
 * the table's check does (owner, 2026-12-07): a PIN only when the kitchen
 * already has something of it and the venue keeps void approval on, never for
 * a signed-in manager; and "fired" is the one definition the server's void
 * uses too.
 */

import { describe, expect, it } from "vitest";
import { SET_STATUS } from "@polaris-app/hospitality/src/model/set-menus";
import { firedLines, voidAsksPin, voidNeedsReason } from "@polaris-app/hospitality/src/model/void-approval";

describe("firedLines", () => {
    it("counts what the kitchen has: sent, ready, served - never pending or void", () => {
        const lines = [
            { id: "a", status: "pending" },
            { id: "b", status: "sent" },
            { id: "c", status: "ready" },
            { id: "d", status: "served" },
            { id: "e", status: "void" }
        ];
        expect(firedLines(lines).map((l) => l.id)).toEqual(["b", "c", "d"]);
    });

    it("counts a set menu's own line once its dishes are under way", () => {
        expect(firedLines([{ status: SET_STATUS, sentAt: null }])).toHaveLength(0);
        expect(firedLines([{ status: SET_STATUS, sentAt: new Date() }])).toHaveLength(1);
        expect(firedLines([{ status: SET_STATUS, sentAt: "2026-12-07T12:00:00Z" }])).toHaveLength(1);
    });
});

describe("voidAsksPin", () => {
    it("asks when the kitchen has it and the venue keeps approval on", () => {
        expect(voidAsksPin({ voidApproval: true, fired: true, manager: false })).toBe(true);
    });

    it("does not ask when the venue turned approval off, as at the table", () => {
        expect(voidAsksPin({ voidApproval: false, fired: true, manager: false })).toBe(false);
    });

    it("does not ask for what the kitchen never had", () => {
        expect(voidAsksPin({ voidApproval: true, fired: false, manager: false })).toBe(false);
    });

    it("never asks a signed-in manager", () => {
        expect(voidAsksPin({ voidApproval: true, fired: true, manager: true })).toBe(false);
    });

    it("asks on a copy read before the setting existed, as every venue did then", () => {
        expect(voidAsksPin({ voidApproval: undefined, fired: true, manager: false })).toBe(true);
    });

    it("needs a reason only for what was fired", () => {
        expect(voidNeedsReason(true)).toBe(true);
        expect(voidNeedsReason(false)).toBe(false);
    });
});
