import { describe, expect, it } from "vitest";
import type { MeetingView } from "@/lib/chat/meetings";
import { withJoined } from "@/app/(app)/chat/call-roster-sync";

const meeting = { id: "m", participants: [{ id: "a", name: "Gia", admission: "admitted" }] } as unknown as MeetingView;

describe("somebody named by a roster frame", () => {
    it("is on the roster at once, and only once", () => {
        const joined = { id: "b", userId: "u", name: "Huw" };
        const next = withJoined(meeting, joined)!;
        expect(next.participants.map((person) => [person.name, person.admission])).toEqual([["Gia", "admitted"], ["Huw", "admitted"]]);
        expect(withJoined(next, joined)).toBe(next);
        expect(withJoined(null, joined)).toBeNull();
    });
});
