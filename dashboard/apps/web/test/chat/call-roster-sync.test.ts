/**
 * Joining a call where others already are draws them at once.
 *
 * What is pinned: an older roster read answered after a newer one is not
 * applied, so a read from before the seat was taken - a room with only this
 * browser in it - cannot replace the full one; and anybody the call server
 * holds that the roster does not list is reported, so the roster is read again
 * instead of leaving them without a tile.
 */

import { describe, expect, it } from "vitest";
import { missingFromRoster, readGate } from "@/app/(app)/chat/call-roster-sync";

type Seat = { id: string; admission: string };
const me: Seat = { id: "seat-me", admission: "admitted" };
const ana: Seat = { id: "seat-ana", admission: "admitted" };
const bea: Seat = { id: "seat-bea", admission: "admitted" };

/** Two overlapping reads, answered in the given order, applied through a gate. */
function joinWith(order: "in-order" | "out-of-order"): Seat[] {
    const gate = readGate();
    let shown: Seat[] = [];
    const apply = (ticket: number, roster: Seat[]) => {
        if (gate.accept(ticket)) shown = roster;
    };
    // Read before the seat was taken, then again once it was.
    const early = gate.next();
    const seated = gate.next();
    if (order === "in-order") {
        apply(early, [me]);
        apply(seated, [me, ana, bea]);
    } else {
        apply(seated, [me, ana, bea]);
        apply(early, [me]);
    }
    return shown;
}

describe("joining a room where others already are", () => {
    it("lists them at once when the reads answer in order", () => {
        expect(joinWith("in-order").map((seat) => seat.id)).toEqual([
            "seat-me",
            "seat-ana",
            "seat-bea"
        ]);
    });

    it("still lists them when the earlier read answers last", () => {
        expect(joinWith("out-of-order").map((seat) => seat.id)).toEqual([
            "seat-me",
            "seat-ana",
            "seat-bea"
        ]);
    });

    it("lists the one other person in a one-to-one call", () => {
        const gate = readGate();
        let shown: Seat[] = [];
        const early = gate.next();
        const seated = gate.next();
        if (gate.accept(seated)) shown = [me, ana];
        if (gate.accept(early)) shown = [me];
        expect(shown).toEqual([me, ana]);
    });

    it("applies an answer while a newer read is still in flight", () => {
        // Roster frames keep asking while somebody joins: an answer must not be
        // thrown away for having a successor, or nothing lands until they stop.
        const gate = readGate();
        const first = gate.next();
        gate.next();
        expect(gate.accept(first)).toBe(true);
    });

    it("refuses what was asked about the previous call", () => {
        const gate = readGate();
        const previous = gate.next();
        gate.reset();
        expect(gate.accept(previous)).toBe(false);
        expect(gate.accept(gate.next())).toBe(true);
    });
});

describe("the call server against the roster", () => {
    it("reports somebody in the room the roster does not list", () => {
        expect(missingFromRoster([me], ["seat-ana"], "seat-me")).toEqual(["seat-ana"]);
    });

    it("reports every missing person in a group call", () => {
        expect(missingFromRoster([me, ana], ["seat-ana", "seat-bea", "seat-cy"], "seat-me")).toEqual([
            "seat-bea",
            "seat-cy"
        ]);
    });

    it("reports nothing when the two agree", () => {
        expect(missingFromRoster([me, ana, bea], ["seat-ana", "seat-bea"], "seat-me")).toEqual([]);
    });

    it("never reports this browser's own seat", () => {
        expect(missingFromRoster([], ["seat-me"], "seat-me")).toEqual([]);
    });

    it("counts a seat still waiting at the door as not listed", () => {
        expect(
            missingFromRoster([me, { id: "seat-ana", admission: "pending" }], ["seat-ana"], "seat-me")
        ).toEqual(["seat-ana"]);
    });
});
