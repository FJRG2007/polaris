/**
 * How the devices screen lays its cards out: which tab holds what, where it
 * opens, and how the gangs of one unit share a card.
 */

import { device } from "./devices-live/fixtures";
import { describe, expect, it } from "vitest";
import * as list from "@polaris-app/places/src/lib/device-list";
import * as cards from "@polaris-app/places/src/lib/device-cards";

const entries = list.listEntries(
    [
        device({ id: "a", name: "Hall left", roomId: "hall", unit: "u1" }),
        device({ id: "b", name: "Hall right", roomId: "hall", unit: "u1" }),
        device({ id: "c", name: "Plug", roomId: "removed" })
    ],
    []
);
const rooms = [{ id: "hall" }];

describe("the tabs", () => {
    it("opens on favorites, then a room, then what is in none", () => {
        expect(cards.defaultTab(entries, rooms, new Set(["device:c"]))).toBe(cards.FAVORITES_TAB);
        expect(cards.defaultTab(entries, rooms, new Set())).toBe("hall");
        expect(cards.defaultTab(entries, [], new Set())).toBe(cards.UNASSIGNED_TAB);
    });

    it("leaves something in a room that is gone unassigned", () => {
        const found = cards.tabEntries(entries, cards.UNASSIGNED_TAB, new Set(), new Set(["hall"]));
        expect(found.map((entry) => entry.key)).toEqual(["device:c"]);
    });
});

describe("the cards", () => {
    it("draws the gangs of one unit as one card", () => {
        const found = cards.cardEntries(entries);
        expect(found.map((card) => card.type === "devices" && card.entries.length)).toEqual([2, 1]);
    });

    it("names the unit by what its gangs share", () => {
        expect(cards.channelNames(["Hall left", "Hall right"])).toEqual({
            title: "Hall",
            channels: ["left", "right"]
        });
        expect(cards.channelNames(["Fan", "Lamp"])).toEqual({
            title: "Fan",
            channels: ["Fan", "Lamp"]
        });
    });
});
