/** Which of the three notice choices each of Polar's alerts falls under. */

import { describe, expect, it } from "vitest";
import { noticesOf, polarNoticeKind } from "@/lib/polar/notice-choice";

describe("polar notice choices", () => {
    it("keeps approvals and questions apart from what finished", () => {
        expect(polarNoticeKind("agent.approval")).toBe("approvals");
        expect(polarNoticeKind("polar.chatReady", { state: "approval" })).toBe("approvals");
        expect(polarNoticeKind("agent.waiting")).toBe("questions");
        expect(polarNoticeKind("polar.chatReady", { state: "done" })).toBe("finished");
        expect(polarNoticeKind("agent.schedule")).toBe("finished");
        expect(polarNoticeKind("security.signin")).toBeNull();
    });

    it("reads an unreadable stored value as not chosen", () => {
        expect(noticesOf({ finished: "sometimes" })).toEqual({});
        expect(noticesOf({ questions: "never" })).toEqual({ questions: "never" });
    });
});
