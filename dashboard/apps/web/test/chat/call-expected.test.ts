/**
 * Answering or joining a call draws whoever is known to be in it at once, and
 * hands each of them over to the roster as it lists them (BUG-0347).
 *
 * What is pinned: the caller from the ring and the room from the line are drawn
 * before any roster exists; somebody the roster lists is drawn from it and not
 * twice; the reader is never drawn as somebody else; and once the roster has
 * answered for this seat it is the whole truth - an expected person it does not
 * list is gone.
 */

import { describe, expect, it } from "vitest";
import {
    expectedFrom,
    expectedTiles,
    noteAnswered,
    takeAnswered
} from "@/app/(app)/chat/call-expected";

const viewer = "user-viewer";
const caller = { userId: "user-caller", name: "Caller" };

describe("drawing a call before its roster", () => {
    it("draws the caller from the ring with no roster at all", () => {
        expect(expectedTiles([caller], undefined, viewer, false)).toEqual([
            { key: "expected:user:user-caller", userId: "user-caller", name: "Caller" }
        ]);
    });

    it("hands somebody over once the roster lists their account", () => {
        const roster = [
            { id: "seat-viewer", userId: viewer },
            { id: "seat-caller", userId: "user-caller" }
        ];
        expect(expectedTiles([caller], roster, viewer, false)).toEqual([]);
    });

    it("matches a guest by seat, since a guest has no account", () => {
        const guest = { id: "seat-guest", userId: null, name: "Guest" };
        expect(expectedTiles([guest], [], viewer, false)).toHaveLength(1);
        expect(expectedTiles([guest], [{ id: "seat-guest", userId: null }], viewer, false)).toEqual([]);
    });

    it("keeps the ones the roster does not list yet in a group", () => {
        const roster = [{ id: "seat-ana", userId: "user-ana" }];
        const expected = [
            caller,
            { id: "seat-ana", userId: "user-ana", name: "Ana" },
            { id: "seat-bea", userId: "user-bea", name: "Bea" }
        ];
        expect(expectedTiles(expected, roster, viewer, false).map((tile) => tile.name)).toEqual([
            "Caller",
            "Bea"
        ]);
    });

    it("never draws the reader as somebody expected", () => {
        const self = { id: "seat-viewer", userId: viewer, name: "Me" };
        expect(expectedTiles([self, caller], undefined, viewer, false).map((tile) => tile.name)).toEqual(
            ["Caller"]
        );
    });

    it("draws somebody once when the ring and the line both name them", () => {
        const expected = expectedFrom(
            { people: [{ id: "seat-caller", userId: "user-caller", name: "Caller" }] },
            caller
        );
        expect(expectedTiles(expected, undefined, viewer, false)).toHaveLength(1);
    });

    it("lets the roster decide once it has answered for this seat", () => {
        expect(expectedTiles([caller], [{ id: "seat-viewer", userId: viewer }], viewer, true)).toEqual(
            []
        );
    });
});

describe("the ring carried to the conversation", () => {
    it("is taken once", () => {
        noteAnswered("meeting-1", caller);
        expect(takeAnswered("meeting-1")).toEqual(caller);
        expect(takeAnswered("meeting-1")).toBeNull();
    });

    it("keeps nothing for a ring that named nobody", () => {
        noteAnswered("meeting-2", { userId: null, name: "" });
        expect(takeAnswered("meeting-2")).toBeNull();
    });
});
