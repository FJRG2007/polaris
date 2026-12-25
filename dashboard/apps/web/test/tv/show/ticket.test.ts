/** The proof a TV's show page carries: one show, one TV, one use, and an end. */

import { describe, expect, it } from "vitest";
import { signTicket, verifyTicket } from "@/lib/tv/show/ticket";

const KEY = "test-key";
const TICKET = { show: "0192f0c4-1111-7222-8333-444455556666", tv: "tv-key-1", until: 2_000 };

describe("a show ticket", () => {
    it("says what it was signed with", () => {
        const token = signTicket(TICKET, "open", KEY);
        expect(verifyTicket(token, "open", KEY, 1_000)).toEqual(TICKET);
    });

    it("is refused once past its end", () => {
        const token = signTicket(TICKET, "open", KEY);
        expect(verifyTicket(token, "open", KEY, 2_000)).toBeNull();
    });

    it("never passes as the other kind, or under another key", () => {
        const token = signTicket(TICKET, "open", KEY);
        expect(verifyTicket(token, "view", KEY, 1_000)).toBeNull();
        expect(verifyTicket(token, "open", "other-key", 1_000)).toBeNull();
    });

    it("is refused when its body was changed", () => {
        const [, proof] = signTicket(TICKET, "open", KEY).split(".");
        const forged = Buffer.from(JSON.stringify({ ...TICKET, tv: "tv-key-2" })).toString(
            "base64url"
        );
        expect(verifyTicket(`${forged}.${proof}`, "open", KEY, 1_000)).toBeNull();
        expect(verifyTicket("nonsense", "open", KEY, 1_000)).toBeNull();
        expect(verifyTicket("", "open", KEY, 1_000)).toBeNull();
    });
});
