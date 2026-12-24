/**
 * Mashing the soundboard draws one emoji on the presser's face, not a queue of
 * them: each sound's cue replaces that person's previous sound cue, since their
 * clips already cut one another off. Reactions still stack, up to a cap.
 */

import { describe, expect, it } from "vitest";
import {
    MAX_SHOWN_PER_PERSON,
    withShown,
    type ShownReaction
} from "@/app/(app)/chat/call-signals";

const sound = (id: string, from: string): ShownReaction => ({
    id,
    from,
    at: 0,
    sound: { emoji: "x", name: "Horn", ref: "default:horn" }
});
const reaction = (id: string, from: string): ShownReaction => ({ id, from, at: 0, reaction: "heart" });

describe("sound cues on a face", () => {
    it("keeps only the latest sound cue of somebody who keeps pressing", () => {
        let shown: ShownReaction[] = [];
        for (let press = 0; press < 20; press += 1) shown = withShown(shown, sound(`s${press}`, "me"));
        expect(shown.map((entry) => entry.id)).toEqual(["s19"]);
    });

    it("leaves other people's sounds and this person's reactions alone", () => {
        let shown: ShownReaction[] = [];
        shown = withShown(shown, sound("a", "other"));
        shown = withShown(shown, reaction("r", "me"));
        shown = withShown(shown, sound("b", "me"));
        shown = withShown(shown, sound("c", "me"));
        expect(shown.map((entry) => entry.id)).toEqual(["a", "r", "c"]);
    });

    it("caps how many reactions one person has on screen, dropping the oldest", () => {
        let shown: ShownReaction[] = [reaction("theirs", "other")];
        for (let tap = 0; tap < 15; tap += 1) shown = withShown(shown, reaction(`r${tap}`, "me"));
        const mine = shown.filter((entry) => entry.from === "me").map((entry) => entry.id);
        expect(mine).toHaveLength(MAX_SHOWN_PER_PERSON);
        expect(mine.at(-1)).toBe("r14");
        expect(shown[0]?.id).toBe("theirs");
    });
});
